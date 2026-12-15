"use client";

import { feePercent, grossFeeApr } from "@/lib/market-risk/pool-fees";

import { useEffect, useMemo, useRef, useState } from "react";
import { hasUsdcFill, receiptMismatch } from "@/lib/swap-confirmation";
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeftRight,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  Briefcase,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  ExternalLink,
  Filter,
  Layers,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Users,
  Wallet,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { CoinGeckoIcon } from "@/components/ui/CoinGeckoIcon";
import { CoinIcon, unwrapCanonicalMint } from "@/components/ui/CoinIcon";
import { MarketOverviewTab } from "./bottom-panel/MarketOverviewTab";
import { PanelState } from "@/components/ui/PanelState";
import { UiTooltip } from "@/components/ui/Tooltip";
import {
  formatSignedPct,
  formatSignedUsd,
  formatTokenPrice,
  formatUsdCompact,
} from "@/lib/format";
import { useLanguage, type Locale } from "@/lib/i18n";
import { useLiveMintTick } from "@/lib/live-tick-hub";
import {
  classifySyntheticDemoDefiMint,
  type DemoDefiPositionKind,
} from "@/lib/portfolio-analytics";
import { parseCoinGeckoAuthorityFlag, type SolanaCriticalAlert } from "@/lib/pretrade-risk";
import type { SolanaMintOnChainIntel } from "@/lib/solana-onchain";
import type { SolanaWalletPortfolio } from "@/lib/solana-wallet-client";
import type { TokenSafetyIntel } from "@/lib/types";
import { SOL_MINT } from "@/lib/solana-assets";
import { CONCENTRATION, fresh, MARKET, topTenShare } from "@/lib/market-risk/policy";
import { isValidSolanaPubkey } from "@/lib/solana-wallet-client";
import { useWorkbenchStore } from "@/store/workbenchStore";
import type {
  TerminalCoinOverview,
  TerminalPoolDetail,
  TerminalRelatedPool,
  TerminalTopHolder,
  TerminalTradeItem,
} from "@/terminal/types";

export interface TerminalBottomTabsProps {
  poolAddress: string;
  baseMint: string;
  baseSymbol: string;
  poolDetail: TerminalPoolDetail | null;
  coinOverview: TerminalCoinOverview | null;
  onSelectPoolAddress: (poolAddress: string) => void;
  onSelectMarketCoin?: (symbol: string) => void;
  livePriceUsd?: number | null;
  walletAddress?: string | null;
  walletPortfolio?: SolanaWalletPortfolio | null;
  onOpenWalletConnect?: () => void;
  onOpenPortfolioTab?: () => void;
  updatedAt?: number | null;
  isStale?: boolean;
  onRetry?: () => void;
  compact?: boolean;
  error?: string | null;
  collapsed?: boolean;
  snapStage?: "compact" | "normal" | "tall";
  onSnap?: () => void;
  onExpandRequest?: () => void;
  onCollapseRequest?: () => void;
}

type BottomTabKey =
  | "positions"
  | "transactions"
  | "market"
  | "security"
  | "holders"
  | "pools";

type TradeFilterKind = "all" | "buy" | "sell" | "whale";
type SortDir = "asc" | "desc";

type TradeSortKey = "timestamp" | "priceUsd" | "amount" | "volumeUsd";
type HolderSortKey = "rank" | "amount" | "percentage" | "valueUsd";
type PoolSortKey =
  | "feeTierBps"
  | "priceUsd"
  | "priceChange24hPct"
  | "volume24hUsd"
  | "apr24h"
  | "reserveUsd"
  | "txns24h";

interface SecurityIntelPayload {
  coingecko?: TokenSafetyIntel | null;
  onChain?: SolanaMintOnChainIntel | null;
  riskScore?: number;
  verdict?: string;
  criticalAlerts?: SolanaCriticalAlert[];
  jupiterImpactPct?: number | null;
  fetchedAt?: string;
}

const SECURITY_CACHE_TTL_MS = 60_000;
const DUST_EPSILON = 1e-8;

function tokenizeSymbolWords(raw: string): string[] {
  return raw
    .trim()
    .toUpperCase()
    .replace(/\$/g, "")
    .split(/[\s/()[\]\-–,:·•]+/)
    .filter(Boolean);
}

function getDemoDefiTag(kind: DemoDefiPositionKind, locale: Locale): string {
  if (kind === "clmm-lp") return "LP";
  if (kind === "kamino-collateral") {
    return locale === "vi" ? "Thế chấp" : "Collateral";
  }
  if (kind === "kamino-supply") {
    return locale === "vi" ? "Gửi lend" : "Lend";
  }
  return locale === "vi" ? "Vay nợ" : "Debt";
}

function computePoolEstApr24hPct(pool: TerminalRelatedPool): number | null {
  return grossFeeApr(pool.volume24hUsd, pool.reserveUsd, pool.feeTierBps);
}

function formatEstApr24h(apr: number | null): string {
  if (apr === null || !Number.isFinite(apr)) return "—";
  if (apr > 999) return ">999%";
  if (apr >= 100) return `${apr.toFixed(0)}%`;
  return `${apr.toFixed(1)}%`;
}

const PAGE_SIZE_EXPANDED = 12;

function shortenAddress(addr: string): string {
  if (!addr || addr.length <= 12) return addr || "—";
  return `${addr.slice(0, 4)}…${addr.slice(-4)}`;
}

function formatCompactAmount(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  const abs = Math.abs(val);
  if (abs >= 1_000_000_000) return `${(val / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${(val / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${(val / 1_000).toFixed(2)}K`;
  if (abs >= 1) return val.toLocaleString("en-US", { maximumFractionDigits: 2 });
  return val.toLocaleString("en-US", { maximumFractionDigits: 5 });
}

function formatTradeTotalUsd(totalUsd: number): string {
  if (!Number.isFinite(totalUsd) || totalUsd <= 0) return "$0.00";
  if (totalUsd < 0.01) return "<$0.01";
  return formatUsdCompact(totalUsd);
}

function formatRelativeAge(
  iso: string,
  referenceMs: number,
  locale: Locale
): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "—";
  const diffSec = Math.max(0, Math.floor((referenceMs - ts) / 1000));
  if (diffSec < 60) return locale === "vi" ? `${diffSec}s trước` : `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return locale === "vi" ? `${diffMin}p trước` : `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return locale === "vi" ? `${diffHr} giờ trước` : `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  return locale === "vi" ? `${diffDay} ngày trước` : `${diffDay}d ago`;
}

function SortableTh({
  label,
  active,
  direction,
  onSort,
  align = "left",
  className = "",
}: {
  label: React.ReactNode;
  active: boolean;
  direction: SortDir;
  onSort: () => void;
  align?: "left" | "right";
  className?: string;
}) {
  return (
    <th
      scope="col"
      aria-sort={
        active ? (direction === "asc" ? "ascending" : "descending") : undefined
      }
      className={`px-1.5 py-1.5 font-medium @[460px]:px-2 ${
        align === "right" ? "text-right" : "text-left"
      } ${className}`.trim()}
    >
      <button
        type="button"
        onClick={onSort}
        className={`nodrag nopan inline-flex items-center gap-0.5 rounded text-[10px] font-medium uppercase tracking-normal transition-colors @[460px]:gap-1 @[460px]:text-[11px] @[460px]:tracking-wider ${
          active ? "text-accent" : "text-zinc-400 hover:text-zinc-100"
        } ${align === "right" ? "ml-auto flex-row-reverse" : ""}`}
      >
        <span>{label}</span>
        {active ? (
          direction === "asc" ? (
            <ArrowUp className="h-3 w-3 shrink-0" aria-hidden="true" />
          ) : (
            <ArrowDown className="h-3 w-3 shrink-0" aria-hidden="true" />
          )
        ) : (
          <ArrowUpDown
            className="h-3 w-3 shrink-0 opacity-45"
            aria-hidden="true"
          />
        )}
      </button>
    </th>
  );
}

function CompactPagination({
  page,
  totalPages,
  onPrev,
  onNext,
  prevLabel,
  nextLabel,
}: {
  page: number;
  totalPages: number;
  onPrev: () => void;
  onNext: () => void;
  prevLabel: string;
  nextLabel: string;
}) {
  if (totalPages <= 1) return null;
  const safeTotal = Math.max(1, totalPages);
  const safePage = Math.min(Math.max(1, page), safeTotal);
  return (
    <div className="inline-flex shrink-0 items-center gap-0.5 rounded-[var(--radius-control)] border border-border bg-surface-0 px-1 py-0.5 font-mono text-[11px] tabular-nums text-zinc-300">
      <button
        type="button"
        onClick={onPrev}
        disabled={safePage <= 1}
        aria-label={prevLabel}
        className="nodrag nopan flex h-5 w-5 items-center justify-center rounded text-zinc-400 transition-colors hover:bg-surface-2 hover:text-zinc-100 disabled:opacity-30"
      >
        <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      <span className="min-w-[38px] text-center text-[11px] text-zinc-300">
        {safePage}/{safeTotal}
      </span>
      <button
        type="button"
        onClick={onNext}
        disabled={safePage >= safeTotal}
        aria-label={nextLabel}
        className="nodrag nopan flex h-5 w-5 items-center justify-center rounded text-zinc-400 transition-colors hover:bg-surface-2 hover:text-zinc-100 disabled:opacity-30"
      >
        <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}

export function TerminalBottomTabs({
  poolAddress,
  baseMint,
  baseSymbol,
  poolDetail,
  coinOverview,
  onSelectPoolAddress,
  livePriceUsd = null,
  walletAddress = null,
  walletPortfolio = null,
  onOpenWalletConnect,
  onOpenPortfolioTab,
  updatedAt = null,
  onRetry,
  error: externalError = null,
  collapsed = false,
  snapStage = "normal",
  onSnap,
  onExpandRequest,
  onCollapseRequest,
}: TerminalBottomTabsProps) {
  const { locale, t } = useLanguage();
  const tradingMode = useWorkbenchStore((s) => s.tradingMode);
  const paperWallet = useWorkbenchStore((s) => s.paperWallet);
  const liveTrades = useWorkbenchStore((s) => s.liveTrades);
  const pools = useWorkbenchStore((s) => s.pools);

  const [activeTab, setActiveTab] = useState<BottomTabKey>("transactions");
  const [tradeFilter, setTradeFilter] = useState<TradeFilterKind>("all");
  const [walletFilter, setWalletFilter] = useState("");
  const [refreshTick, setRefreshTick] = useState(0);
  const manualRefreshRef = useRef(false);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [copiedMint, setCopiedMint] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Lazy Security audit state with 60s in-component Map cache
  const intelKey = baseMint ? `${baseMint}:${poolAddress}` : "";
  const intelCacheRef = useRef<
    Map<string, { data: SecurityIntelPayload; fetchedAtMs: number }>
  >(new Map());
  const forceIntelRefreshRef = useRef(false);
  const [intelRefreshTick, setIntelRefreshTick] = useState(0);
  const [intelState, setIntelState] = useState<{
    key: string;
    data: SecurityIntelPayload | null;
    loading: boolean;
    error: string | null;
  }>({ key: "", data: null, loading: false, error: null });

  const positionLiveTick = useLiveMintTick(
    activeTab === "positions" && !collapsed ? baseMint || null : null,
    poolAddress || null
  );

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (collapsed || (activeTab !== "positions" && activeTab !== "transactions")) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) setNowMs(Date.now());
    }, activeTab === "transactions" ? 10_000 : 30_000);
    return () => window.clearInterval(timer);
  }, [activeTab, collapsed]);

  // Lazily fetch /api/solana-intel ONLY when Security tab is active & expanded
  useEffect(() => {
    if (activeTab !== "security" || collapsed || !baseMint) return;
    const reqKey = `${baseMint}:${poolAddress}`;
    const controller = new AbortController();

    const loadIntel = async () => {
      const cached = intelCacheRef.current.get(reqKey);
      const forceRefresh = forceIntelRefreshRef.current;
      forceIntelRefreshRef.current = false;

      if (
        !forceRefresh &&
        cached &&
        Date.now() - cached.fetchedAtMs < SECURITY_CACHE_TTL_MS
      ) {
        setIntelState({
          key: reqKey,
          data: cached.data,
          loading: false,
          error: null,
        });
        return;
      }

      setIntelState((prev) => ({
        key: reqKey,
        data: prev.key === reqKey ? prev.data : cached?.data ?? null,
        loading: true,
        error: null,
      }));

      try {
        const qs = new URLSearchParams({
          mint: baseMint,
          symbol: baseSymbol || "TOKEN",
        });
        if (poolAddress) {
          qs.set("pool", poolAddress);
        }
        const res = await fetch(`/api/solana-intel?${qs.toString()}`, {
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as SecurityIntelPayload;
        if (controller.signal.aborted) return;
        intelCacheRef.current.set(reqKey, {
          data: json,
          fetchedAtMs: Date.now(),
        });
        setIntelState({
          key: reqKey,
          data: json,
          loading: false,
          error: null,
        });
      } catch (err) {
        if ((err as { name?: string })?.name === "AbortError") return;
        const msg =
          err instanceof Error ? err.message : "Failed to load security audit";
        setIntelState((prev) => ({
          key: reqKey,
          data: prev.key === reqKey ? prev.data : null,
          loading: false,
          error: msg,
        }));
      }
    };

    void loadIntel();
    return () => controller.abort();
  }, [activeTab, collapsed, baseMint, poolAddress, baseSymbol, intelRefreshTick]);

  const handleCopyMint = async () => {
    if (!baseMint) return;
    try {
      await navigator.clipboard.writeText(baseMint);
      setCopiedMint(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedMint(false), 1_600);
    } catch {
      toast.error(
        t("Không thể sao chép địa chỉ mint", "Failed to copy mint address")
      );
    }
  };

  const handleRefreshIntel = () => {
    forceIntelRefreshRef.current = true;
    setIntelRefreshTick((tick) => tick + 1);
  };

  // Sort states per table
  const [tradeSort, setTradeSort] = useState<{ key: TradeSortKey; dir: SortDir }>({
    key: "timestamp",
    dir: "desc",
  });
  const [holderSort, setHolderSort] = useState<{
    key: HolderSortKey;
    dir: SortDir;
  }>({ key: "rank", dir: "asc" });
  const [poolSort, setPoolSort] = useState<{ key: PoolSortKey; dir: SortDir }>({
    key: "volume24hUsd",
    dir: "desc",
  });

  // Scoped page state keyed by context so switching pool/filter resets to page 1 cleanly
  const [pageState, setPageState] = useState<{ scope: string; page: number }>({
    scope: "",
    page: 1,
  });

  // Pool trades + Pro top holders + related DEX pools (strictly scoped by poolKey so switching coins never flashes stale rows!)
  const activePoolKey = poolAddress && baseMint ? `${poolAddress}:${baseMint}` : "";
  const [loadedPoolKey, setLoadedPoolKey] = useState<string>("");
  const [trades, setTrades] = useState<TerminalTradeItem[]>([]);
  const [holders, setHolders] = useState<TerminalTopHolder[]>([]);
  const [holderRead, setHolderRead] = useState({ source: "", at: 0, slot: 0 });
  const [relatedPools, setRelatedPools] = useState<TerminalRelatedPool[]>([]);
  const [poolDataLoading, setPoolDataLoading] = useState(false);
  const [unavailableTabs, setUnavailableTabs] = useState<BottomTabKey[]>([]);
  const [poolDataError, setPoolDataError] = useState<string | null>(null);
  const [poolDataFetchedAt, setPoolDataFetchedAt] = useState<number>(0);
  const [tape, setTape] = useState({ observedAt: 0, stale: false });

  const isCurrentPoolDataReady =
    Boolean(activePoolKey) && loadedPoolKey === activePoolKey;
  const tapeAge = nowMs - tape.observedAt;
  const expiredTape = isCurrentPoolDataReady && tape.observedAt > 0 && tapeAge >= 120_000;
  const showSnapshot = isCurrentPoolDataReady && (tape.stale || !!poolDataError || tapeAge >= 45_000);
  const scopedTrades = useMemo(
    () => (isCurrentPoolDataReady && !expiredTape ? trades : []),
    [isCurrentPoolDataReady, expiredTape, trades]
  );
  const scopedHolders = useMemo(
    () => (isCurrentPoolDataReady ? holders : []),
    [isCurrentPoolDataReady, holders]
  );
  const scopedRelatedPools = useMemo(
    () => (isCurrentPoolDataReady ? relatedPools : []),
    [isCurrentPoolDataReady, relatedPools]
  );
  const effectivePoolLoading =
    poolDataLoading ||
    (Boolean(activePoolKey) && !isCurrentPoolDataReady && !poolDataError);

  // Start with trades only. Defer holder RPC and related pools until the trader opens those views.
  const needsPoolExtras = activeTab === "holders" || activeTab === "pools";
  useEffect(() => {
    if (!poolAddress || !baseMint) return;
    const reqKey = `${poolAddress}:${baseMint}`;
    const controller = new AbortController();

    const load = async () => {
      setPoolDataLoading(true);
      setPoolDataError(null);
      try {
        const res = await fetch(
          `/api/terminal/trades-holders?pool=${encodeURIComponent(poolAddress)}${needsPoolExtras ? `&mint=${encodeURIComponent(baseMint)}` : ""}`,
          { signal: controller.signal }
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as {
          trades?: TerminalTradeItem[];
          tradesFetchedAt?: string | null;
          tradesStale?: boolean;
          unavailable?: BottomTabKey[];
          holders?: TerminalTopHolder[];
          holderSource?: string;
          holderUpdatedAt?: number | null;
          holderSlot?: number | null;
          relatedPools?: TerminalRelatedPool[];
        };
        if (controller.signal.aborted) return;
        const observedAt = Date.parse(json.tradesFetchedAt ?? "");
        setTape({ observedAt: Number.isFinite(observedAt) ? observedAt : 0, stale: json.tradesStale === true });
        setNowMs(Date.now());
        setUnavailableTabs(json.unavailable ?? []);
        setTrades(Array.isArray(json.trades) ? json.trades : []);
        setHolders(Array.isArray(json.holders) ? json.holders : []);
        setHolderRead({ source: json.holderSource === "coingecko-pro" ? "CoinGecko Pro"
          : json.holderSource === "solana-rpc" ? "Solana RPC" : "",
          at: json.holderUpdatedAt ?? 0, slot: json.holderSlot ?? 0 });
        setRelatedPools(
          Array.isArray(json.relatedPools) ? json.relatedPools : []
        );
        setLoadedPoolKey(reqKey);
        setPoolDataFetchedAt(Date.now());
      } catch (err) {
        if (controller.signal.aborted) return;
        const msg =
          err instanceof Error
            ? err.message
            : "Failed to load trades & holders";
        setPoolDataError(msg);
        if (manualRefreshRef.current) {
          toast.error(
            t(
              "Lỗi tải dữ liệu giao dịch & ví",
              "Failed to refresh trades & holders"
            ),
            { description: msg }
          );
        }
      } finally {
        manualRefreshRef.current = false;
        if (!controller.signal.aborted) {
          setPoolDataLoading(false);
        }
      }
    };

    const timer = window.setTimeout(() => void load(), needsPoolExtras || refreshTick > 0 ? 0 : 400);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [poolAddress, baseMint, refreshTick, t, needsPoolExtras]);

  // Keep a visible tape current without refetching the holder RPC or polling hidden tabs.
  useEffect(() => {
    if (collapsed || activeTab !== "transactions" || !activePoolKey) return;
    const refreshVisible = () => {
      if (!document.hidden) setRefreshTick(tick => tick + 1);
    };
    const timer = window.setInterval(refreshVisible, 60_000);
    document.addEventListener("visibilitychange", refreshVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshVisible);
    };
  }, [collapsed, activeTab, activePoolKey]);

  const toggleTradeSort = (key: TradeSortKey) => {
    setTradeSort((prev) =>
      prev.key === key
        ? { key, dir: prev.dir === "desc" ? "asc" : "desc" }
        : { key, dir: "desc" }
    );
  };

  const toggleHolderSort = (key: HolderSortKey) => {
    setHolderSort((prev) =>
      prev.key === key
        ? { key, dir: prev.dir === "desc" ? "asc" : "desc" }
        : { key, dir: key === "rank" ? "asc" : "desc" }
    );
  };

  const togglePoolSort = (key: PoolSortKey) => {
    setPoolSort((prev) =>
      prev.key === key
        ? { key, dir: prev.dir === "desc" ? "asc" : "desc" }
        : { key, dir: key === "feeTierBps" ? "asc" : "desc" }
    );
  };

  const filteredTrades = useMemo(() => {
    const q = walletFilter.trim().toLowerCase();
    const list = scopedTrades.filter((item) => {
      if (tradeFilter === "buy" && item.kind !== "buy") return false;
      if (tradeFilter === "sell" && item.kind !== "sell") return false;
      if (tradeFilter === "whale" && !item.isWhale) return false;
      if (q && !item.makerAddress.toLowerCase().includes(q)) return false;
      return true;
    });
    const mult = tradeSort.dir === "asc" ? 1 : -1;
    return [...list].sort((a, b) => {
      if (tradeSort.key === "timestamp") {
        return (Date.parse(a.timestamp) - Date.parse(b.timestamp)) * mult;
      }
      if (tradeSort.key === "priceUsd") {
        return (a.priceUsd - b.priceUsd) * mult;
      }
      if (tradeSort.key === "amount") {
        const aAmt = a.kind === "buy" ? a.toTokenAmount : a.fromTokenAmount;
        const bAmt = b.kind === "buy" ? b.toTokenAmount : b.fromTokenAmount;
        return (aAmt - bAmt) * mult;
      }
      return (a.volumeUsd - b.volumeUsd) * mult;
    });
  }, [scopedTrades, tradeFilter, walletFilter, tradeSort]);

  const maxTradeVol = useMemo(() => {
    let max = 1;
    for (const item of filteredTrades) {
      if (item.volumeUsd > max) max = item.volumeUsd;
    }
    return max;
  }, [filteredTrades]);

  const sortedHolders = useMemo(() => {
    const mult = holderSort.dir === "asc" ? 1 : -1;
    return [...scopedHolders.slice(0, 40)].sort((a, b) => {
      const av = a[holderSort.key], bv = b[holderSort.key];
      if (av === null || bv === null) return av === bv ? 0 : av === null ? 1 : -1;
      return (av - bv) * mult;
    });
  }, [scopedHolders, holderSort]);

  const holderSource = isCurrentPoolDataReady ? holderRead.source : "";
  const holderCurrent = !!holderSource && fresh(holderRead.at, nowMs, holderRead.slot ? MARKET.maxAgeMs : MARKET.holderAgeMs);
  const top10HolderPct = useMemo(() => holderCurrent
    ? topTenShare(scopedHolders.filter(h => isValidSolanaPubkey(h.address))) : null, [holderCurrent, scopedHolders]);

  const sortedPools = useMemo(() => {
    const mult = poolSort.dir === "asc" ? 1 : -1;
    return [...scopedRelatedPools].sort((a, b) => {
      if (poolSort.key === "apr24h") {
        const av = computePoolEstApr24hPct(a);
        const bv = computePoolEstApr24hPct(b);
        if (av === null && bv === null) return 0;
        if (av === null) return 1;
        if (bv === null) return -1;
        return (av - bv) * mult;
      }
      const av = a[poolSort.key];
      const bv = b[poolSort.key];
      if (av == null || bv == null) return Number(av == null) - Number(bv == null);
      return (av - bv) * mult;
    });
  }, [scopedRelatedPools, poolSort]);

  // Buy/Sell orderflow pressure derived strictly from scopedTrades
  const orderflowStats = useMemo(() => {
    let buyVolUsd = 0;
    let sellVolUsd = 0;
    let buyCount = 0;
    let sellCount = 0;
    for (const item of scopedTrades) {
      const vol =
        Number.isFinite(item.volumeUsd) && item.volumeUsd > 0
          ? item.volumeUsd
          : 0;
      if (item.kind === "buy") {
        buyVolUsd += vol;
        buyCount += 1;
      } else {
        sellVolUsd += vol;
        sellCount += 1;
      }
    }
    const totalVol = buyVolUsd + sellVolUsd;
    const totalCount = buyCount + sellCount;
    const rawBuyPct =
      totalVol > 0
        ? Math.round((buyVolUsd / totalVol) * 100)
        : totalCount > 0
          ? Math.round((buyCount / totalCount) * 100)
          : 50;
    return {
      buyVolUsd,
      sellVolUsd,
      buyCount,
      sellCount,
      buyPct: Math.min(100, Math.max(0, rawBuyPct)),
    };
  }, [scopedTrades]);

  // Pool metadata, logo, and effective price for Positions & Security tabs
  const matchedStorePool = useMemo(
    () =>
      pools.find((p) => p.address === poolAddress) ??
      pools.find((p) => baseMint && p.baseMint === baseMint) ??
      null,
    [pools, poolAddress, baseMint]
  );

  const effectivePriceUsd = useMemo(() => {
    if (
      positionLiveTick.priceUsd !== null &&
      Number.isFinite(positionLiveTick.priceUsd) &&
      positionLiveTick.priceUsd > 0
    ) {
      return positionLiveTick.priceUsd;
    }
    if (
      typeof livePriceUsd === "number" &&
      Number.isFinite(livePriceUsd) &&
      livePriceUsd > 0
    ) {
      return livePriceUsd;
    }
    if (
      poolDetail &&
      Number.isFinite(poolDetail.priceUsd) &&
      poolDetail.priceUsd > 0
    ) {
      return poolDetail.priceUsd;
    }
    if (
      matchedStorePool &&
      Number.isFinite(matchedStorePool.priceUsd) &&
      matchedStorePool.priceUsd > 0
    ) {
      return matchedStorePool.priceUsd;
    }
    return 0;
  }, [positionLiveTick.priceUsd, livePriceUsd, poolDetail, matchedStorePool]);

  const baseLogoUrl = useMemo(() => {
    return (
      poolDetail?.baseToken.imageUrl ??
      coinOverview?.imageUrl ??
      matchedStorePool?.baseImageUrl ??
      null
    );
  }, [poolDetail, coinOverview, matchedStorePool]);

  // Pair-scoped Demo positions (spot + Demo DeFi) & pair order history
  const demoPositionData = useMemo(() => {
    const targetSym = baseSymbol.trim().toUpperCase();
    const rows: Array<{
      id: string;
      mint: string;
      symbol: string;
      tag: string | null;
      isDefi: boolean;
      isDebt: boolean;
      amount: number;
      avgEntryPriceUsd: number;
      costBasisUsd: number;
      valueUsd: number;
      pnlUsd: number;
      pnlPct: number;
    }> = [];

    for (const pos of Object.values(paperWallet.positions)) {
      if (!pos || !Number.isFinite(pos.amount) || pos.amount <= DUST_EPSILON) {
        continue;
      }
      const defiKind = classifySyntheticDemoDefiMint(pos.mint);
      if (defiKind === null) {
        const matchesSpot =
          (Boolean(baseMint) && pos.mint === baseMint) ||
          (!baseMint && Boolean(targetSym) && pos.symbol.trim().toUpperCase() === targetSym);
        if (!matchesSpot) continue;

        const unitPrice =
          effectivePriceUsd > 0 ? effectivePriceUsd : pos.lastPriceUsd;
        const valueUsd = pos.amount * unitPrice;
        const pnlUsd = valueUsd - pos.costBasisUsd;
        const pnlPct =
          pos.costBasisUsd > 0 ? (pnlUsd / pos.costBasisUsd) * 100 : 0;

        rows.push({
          id: `spot:${pos.mint}`,
          mint: pos.mint,
          symbol: pos.symbol || baseSymbol,
          tag: null,
          isDefi: false,
          isDebt: false,
          amount: pos.amount,
          avgEntryPriceUsd: pos.avgEntryPriceUsd,
          costBasisUsd: pos.costBasisUsd,
          valueUsd,
          pnlUsd,
          pnlPct,
        });
      } else {
        const unwrappedMint = unwrapCanonicalMint(pos.mint);
        const lpPoolAddr = pos.mint.startsWith("defi:lp:")
          ? pos.mint.slice("defi:lp:".length)
          : "";
        const symTokens = tokenizeSymbolWords(pos.symbol);
        const matchesDefi =
          (Boolean(baseMint) && unwrappedMint === baseMint) ||
          (Boolean(poolAddress) &&
            (pos.poolAddress === poolAddress || lpPoolAddr === poolAddress)) ||
          (Boolean(targetSym) && symTokens.includes(targetSym));
        if (!matchesDefi) continue;

        const isDebt = defiKind === "kamino-debt";
        const isDirectBaseToken =
          !isDebt &&
          (defiKind !== "clmm-lp" || pos.mint.includes(":inventory:")) &&
          Boolean(baseMint) &&
          unwrappedMint === baseMint;
        const unitPrice = isDebt
          ? Math.abs(pos.lastPriceUsd || pos.avgEntryPriceUsd || 1)
          : isDirectBaseToken && effectivePriceUsd > 0
            ? effectivePriceUsd
            : pos.lastPriceUsd > 0
              ? pos.lastPriceUsd
              : pos.avgEntryPriceUsd;
        const rawValueUsd = pos.amount * unitPrice;
        const valueUsd = isDebt ? -Math.abs(rawValueUsd) : rawValueUsd;
        const pnlUsd = isDebt ? 0 : rawValueUsd - pos.costBasisUsd;
        const pnlPct =
          !isDebt && pos.costBasisUsd > 0 ? (pnlUsd / pos.costBasisUsd) * 100 : 0;

        rows.push({
          id: `defi:${pos.mint}`,
          mint: pos.mint,
          symbol: pos.symbol,
          tag: getDemoDefiTag(defiKind, locale),
          isDefi: true,
          isDebt,
          amount: pos.amount,
          avgEntryPriceUsd: pos.avgEntryPriceUsd,
          costBasisUsd: pos.costBasisUsd,
          valueUsd,
          pnlUsd,
          pnlPct,
        });
      }
    }

    if (
      baseMint === "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" &&
      paperWallet.usdcBalance > 0.01 &&
      !rows.some((r) => !r.isDefi && r.mint === baseMint)
    ) {
      rows.push({
        id: `spot:${baseMint}`,
        mint: baseMint,
        symbol: "USDC",
        tag: null,
        isDefi: false,
        isDebt: false,
        amount: paperWallet.usdcBalance,
        avgEntryPriceUsd: 1,
        costBasisUsd: paperWallet.usdcBalance,
        valueUsd: paperWallet.usdcBalance,
        pnlUsd: 0,
        pnlPct: 0,
      });
    }

    rows.sort((a, b) => {
      if (a.isDefi !== b.isDefi) return a.isDefi ? 1 : -1;
      return Math.abs(b.valueUsd) - Math.abs(a.valueUsd);
    });

    const pairTrades = paperWallet.trades
      .filter((tr) => {
        if (tr.demoReceipt) return false;
        const unwrapped = unwrapCanonicalMint(tr.mint);
        return (
          (Boolean(baseMint) &&
            (tr.mint === baseMint || unwrapped === baseMint)) ||
          (!baseMint && Boolean(targetSym) && tr.symbol.trim().toUpperCase() === targetSym)
        );
      })
      .sort((a, b) => (Date.parse(b.timestamp) || 0) - (Date.parse(a.timestamp) || 0))
      .slice(0, 8);

    return { rows, pairTrades };
  }, [paperWallet, baseMint, baseSymbol, poolAddress, effectivePriceUsd, locale]);

  // Pair-scoped Live Wallet positions (spot + on-chain DeFi) & live trade receipts
  const livePositionData = useMemo(() => {
    const targetSym = baseSymbol.trim().toUpperCase();
    const rows: Array<{
      id: string;
      mint: string;
      symbol: string;
      logoUrl: string | null;
      tag: string | null;
      isDefi: boolean;
      isDebt: boolean;
      amount: number | null;
      valueUsd: number;
      sharePct: number | null;
      solscanUrl: string | null;
    }> = [];

    if (walletPortfolio) {
      const totalPortfolioUsd =
        Number.isFinite(walletPortfolio.totalValueUsd) &&
        walletPortfolio.totalValueUsd > 0
          ? walletPortfolio.totalValueUsd
          : 0;

      let matchedNativeSol = false;
      for (const h of walletPortfolio.holdings) {
        if (!Number.isFinite(h.amount) || h.amount <= DUST_EPSILON) continue;
        const isSolNative =
          baseMint === SOL_MINT && h.tokenProgram === "native-sol";
        const matches =
          (Boolean(baseMint) && h.mint === baseMint) ||
          isSolNative ||
          (!baseMint && Boolean(targetSym) && h.symbol.trim().toUpperCase() === targetSym);
        if (!matches) continue;
        if (isSolNative) matchedNativeSol = true;

        const useLiveSpot =
          effectivePriceUsd > 0 && (h.mint === baseMint || isSolNative);
        const valueUsd = useLiveSpot ? h.amount * effectivePriceUsd : h.valueUsd;
        const sharePct =
          totalPortfolioUsd > 0
            ? Math.min(100, (Math.abs(valueUsd) / totalPortfolioUsd) * 100)
            : null;

        rows.push({
          id: `live-spot:${h.mint}:${h.tokenProgram}`,
          mint: h.mint,
          symbol: h.symbol || baseSymbol,
          logoUrl: h.logoUrl ?? (h.mint === baseMint ? baseLogoUrl : null),
          tag: h.tokenProgram === "token-2022" ? "Token-2022" : null,
          isDefi: false,
          isDebt: false,
          amount: h.amount,
          valueUsd,
          sharePct,
          solscanUrl: walletPortfolio.address
            ? `https://solscan.io/account/${walletPortfolio.address}`
            : null,
        });
      }

      if (
        baseMint === SOL_MINT &&
        !matchedNativeSol &&
        walletPortfolio.solBalance > DUST_EPSILON
      ) {
        const unitPrice =
          effectivePriceUsd > 0 ? effectivePriceUsd : walletPortfolio.solPriceUsd;
        const valueUsd = walletPortfolio.solBalance * unitPrice;
        rows.push({
          id: "live-spot:native-sol",
          mint: SOL_MINT,
          symbol: "SOL",
          logoUrl: baseLogoUrl,
          tag: null,
          isDefi: false,
          isDebt: false,
          amount: walletPortfolio.solBalance,
          valueUsd,
          sharePct:
            totalPortfolioUsd > 0
              ? Math.min(100, (Math.abs(valueUsd) / totalPortfolioUsd) * 100)
              : null,
          solscanUrl: walletPortfolio.address
            ? `https://solscan.io/account/${walletPortfolio.address}`
            : null,
        });
      }

      for (const dp of walletPortfolio.defiPositions ?? []) {
        const symTokens = tokenizeSymbolWords(dp.symbol);
        const labelTokens = tokenizeSymbolWords(dp.label);
        const matchesDefi =
          (Boolean(baseMint) && dp.mint === baseMint) ||
          (Boolean(poolAddress) && dp.poolAddress === poolAddress) ||
          (Boolean(targetSym) &&
            (symTokens.includes(targetSym) || labelTokens.includes(targetSym)));
        if (!matchesDefi) continue;

        const isDebt = dp.kind === "lending-borrow";
        const kindTag =
          dp.kind === "clmm-lp"
            ? `${dp.protocolLabel} LP`
            : dp.kind === "lending-deposit"
              ? `${dp.protocolLabel} ${t("Gửi", "Supply")}`
              : dp.kind === "lending-borrow"
                ? `${dp.protocolLabel} ${t("Vay", "Debt")}`
                : `${dp.protocolLabel} LST`;
        const sharePct =
          totalPortfolioUsd > 0
            ? Math.min(100, (Math.abs(dp.valueUsd) / totalPortfolioUsd) * 100)
            : null;

        rows.push({
          id: `live-defi:${dp.id}`,
          mint: dp.mint ?? baseMint,
          symbol: dp.label || dp.symbol,
          logoUrl: dp.mint === baseMint ? baseLogoUrl : null,
          tag: kindTag,
          isDefi: true,
          isDebt,
          amount:
            typeof dp.amountUi === "number" && Number.isFinite(dp.amountUi)
              ? dp.amountUi
              : null,
          valueUsd: isDebt ? -Math.abs(dp.valueUsd) : dp.valueUsd,
          sharePct,
          solscanUrl: dp.solscanUrl || null,
        });
      }
    }

    const activeAddr = walletPortfolio?.address || walletAddress || "";
    const pairTrades = liveTrades
      .filter((tr) => {
        if (!activeAddr || tr.walletAddress !== activeAddr) {
          return false;
        }
        return (
          (Boolean(baseMint) && tr.mint === baseMint) ||
          (!baseMint && Boolean(targetSym) && tr.symbol.trim().toUpperCase() === targetSym)
        );
      })
      .sort((a, b) => (Date.parse(b.timestamp) || 0) - (Date.parse(a.timestamp) || 0))
      .slice(0, 8);

    return { rows, pairTrades };
  }, [
    walletPortfolio,
    walletAddress,
    liveTrades,
    baseMint,
    baseSymbol,
    poolAddress,
    effectivePriceUsd,
    baseLogoUrl,
    t,
  ]);

  const activePairPositionCount =
    tradingMode === "demo"
      ? demoPositionData.rows.length
      : livePositionData.rows.length;

  // Derived Security tab metrics (clean, zero slop)
  const scopedIntel = intelState.key === intelKey ? intelState.data : null;
  const scopedIntelLoading =
    intelState.key === intelKey ? intelState.loading : activeTab === "security" && Boolean(intelKey);
  const scopedIntelError = intelState.key === intelKey ? intelState.error : null;

  const securityMetrics = useMemo(() => {
    const onChain = scopedIntel?.onChain ?? null;
    const cg = scopedIntel?.coingecko ?? null;
    const isNativeSol = baseMint === SOL_MINT;

    // 1. Verdict pill (An toàn / Cảnh báo / Rủi ro cao)
    const rawVerdict = scopedIntel?.verdict ?? cg?.verdict ?? null;
    const rawScore = scopedIntel?.riskScore;
    let verdictTier: "safe" | "caution" | "danger" | "pending" = "pending";
    if (rawVerdict === "High Risk" || (typeof rawScore === "number" && rawScore < 45)) {
      verdictTier = "danger";
    } else if (
      rawVerdict === "Caution" ||
      (typeof rawScore === "number" && rawScore < 85)
    ) {
      verdictTier = "caution";
    } else if (
      rawVerdict === "Clean" ||
      (typeof rawScore === "number" && rawScore >= 85)
    ) {
      verdictTier = "safe";
    }

    // 2. Mint Authority
    let mintAuthActive: boolean | null = null;
    let mintAuthAddr: string | null = null;
    if (isNativeSol) {
      mintAuthActive = false;
    } else if (onChain?.ok) {
      mintAuthActive = Boolean(onChain.mintAuthority);
      mintAuthAddr = onChain.mintAuthority;
    } else {
      const parsed = parseCoinGeckoAuthorityFlag(
        cg?.mintAuthority ?? coinOverview?.mintAuthority
      );
      if (parsed !== null) {
        mintAuthActive = parsed;
      }
    }

    // 3. Freeze Authority
    let freezeAuthActive: boolean | null = null;
    let freezeAuthAddr: string | null = null;
    if (isNativeSol) {
      freezeAuthActive = false;
    } else if (onChain?.ok) {
      freezeAuthActive = Boolean(onChain.freezeAuthority);
      freezeAuthAddr = onChain.freezeAuthority;
    } else {
      const parsed = parseCoinGeckoAuthorityFlag(
        cg?.freezeAuthority ?? coinOverview?.freezeAuthority
      );
      if (parsed !== null) {
        freezeAuthActive = parsed;
      }
    }

    // 4. Token Standard & Token-2022 Risky Extensions
    const tokenProgram = onChain?.ok ? onChain.tokenProgram : null;
    const riskyExtensions: string[] = [];
    if (onChain?.ok && onChain.tokenProgram === "token-2022") {
      const ext = onChain.extensions;
      const feeBps =
        ext?.transferFeeConfig?.transferFeeBasisPoints ??
        onChain.transferFeeBps ??
        0;
      if (feeBps > 0) {
        riskyExtensions.push(`TransferFee ${(feeBps / 100).toFixed(2)}%`);
      }
      if (ext?.permanentDelegate || onChain.permanentDelegate) {
        riskyExtensions.push("PermanentDelegate");
      }
      if (ext?.transferHook?.programId || onChain.transferHook) {
        riskyExtensions.push("TransferHook");
      }
      if (ext?.pausableConfig?.paused || ext?.pausableConfig?.authority) {
        riskyExtensions.push("Pausable");
      }
      if (ext?.defaultAccountState?.toLowerCase() === "frozen") {
        riskyExtensions.push("DefaultFrozen");
      }
    }

    // 5. Top 10 Supply Concentration
    const top10Pct = onChain?.top10SupplyPct ?? cg?.top10HolderPct ?? top10HolderPct;
    const top10Source = onChain?.top10SupplyPct != null ? "Solana RPC" : cg?.top10HolderPct != null
      ? cg.source === "coingecko-pro" ? "CoinGecko Pro" : "GeckoTerminal" : holderSource;

    // 6. Liquidity / FDV & Vol/Liq ratio
    const reserveUsd =
      poolDetail?.reserveUsd && poolDetail.reserveUsd > 0
        ? poolDetail.reserveUsd
        : matchedStorePool?.reserveUsd && matchedStorePool.reserveUsd > 0
          ? matchedStorePool.reserveUsd
          : null;
    const fdvUsd =
      poolDetail?.fdvUsd ??
      coinOverview?.fdvUsd ??
      matchedStorePool?.fdvUsd ??
      null;
    const vol24hUsd =
      poolDetail?.volumeUsd?.h24 ?? matchedStorePool?.volume24hUsd ?? null;
    const volToLiq =
      reserveUsd && reserveUsd > 0 && vol24hUsd !== null && vol24hUsd > 0
        ? vol24hUsd / reserveUsd
        : null;

    // 7. Contract / Slippage
    const jupiterImpactPct =
      typeof scopedIntel?.jupiterImpactPct === "number" &&
      Number.isFinite(scopedIntel.jupiterImpactPct)
        ? scopedIntel.jupiterImpactPct
        : null;
    const feeTierBps =
      poolDetail?.feeTierBps ?? matchedStorePool?.feeTierBps ?? null;
    const dexName =
      poolDetail?.dexName ?? matchedStorePool?.dexName ?? "Solana DEX";

    // 8. Top 2 actionable alerts (danger / warn only — exclude "ok" noise)
    const alerts = (scopedIntel?.criticalAlerts ?? [])
      .filter((a) => a.level === "danger" || a.level === "warn")
      .slice(0, 2);

    const mintAlertLevel = (scopedIntel?.criticalAlerts ?? []).find((a) =>
      a.title.toLowerCase().includes("mint authority")
    )?.level;

    return {
      isNativeSol,
      verdictTier,
      mintAuthActive,
      mintAuthAddr,
      mintAlertLevel,
      freezeAuthActive,
      freezeAuthAddr,
      tokenProgram,
      riskyExtensions,
      top10Pct, top10Source,
      reserveUsd,
      fdvUsd,
      volToLiq,
      jupiterImpactPct,
      feeTierBps,
      dexName,
      gtVerified: Boolean(cg?.gtVerified ?? coinOverview?.gtVerified),
      anomalousTradesCount: cg?.anomalousTradesCount ?? 0,
      alerts,
    };
  }, [
    scopedIntel,
    baseMint,
    coinOverview,
    top10HolderPct,
    holderSource,
    poolDetail,
    matchedStorePool,
  ]);

  // Pagination calculation scoped to active tab + pool + filter + sort
  const currentScope = useMemo(() => {
    if (activeTab === "transactions") {
      return `tx:${poolAddress}:${tradeFilter}:${walletFilter.trim().toLowerCase()}:${tradeSort.key}:${tradeSort.dir}`;
    }
    if (activeTab === "holders") {
      return `hd:${poolAddress}:${baseMint}:${holderSort.key}:${holderSort.dir}`;
    }
    if (activeTab === "pools") {
      return `pl:${poolAddress}:${baseMint}:${poolSort.key}:${poolSort.dir}`;
    }
    return `${activeTab}:${poolAddress}:${baseMint}`;
  }, [
    activeTab,
    poolAddress,
    baseMint,
    tradeFilter,
    walletFilter,
    tradeSort,
    holderSort,
    poolSort,
  ]);

  const rawPage = pageState.scope === currentScope ? pageState.page : 1;

  const tradesTotalPages = Math.max(
    1,
    Math.ceil(filteredTrades.length / PAGE_SIZE_EXPANDED)
  );
  const holdersTotalPages = Math.max(
    1,
    Math.ceil(sortedHolders.length / PAGE_SIZE_EXPANDED)
  );
  const poolsTotalPages = Math.max(
    1,
    Math.ceil(sortedPools.length / PAGE_SIZE_EXPANDED)
  );

  const tradesPage = Math.min(rawPage, tradesTotalPages);
  const holdersPage = Math.min(rawPage, holdersTotalPages);
  const poolsPage = Math.min(rawPage, poolsTotalPages);

  const visibleTrades = useMemo(() => {
    const start = (tradesPage - 1) * PAGE_SIZE_EXPANDED;
    return filteredTrades.slice(start, start + PAGE_SIZE_EXPANDED);
  }, [filteredTrades, tradesPage]);

  const visibleHolders = useMemo(() => {
    const start = (holdersPage - 1) * PAGE_SIZE_EXPANDED;
    return sortedHolders.slice(start, start + PAGE_SIZE_EXPANDED);
  }, [sortedHolders, holdersPage]);

  const visiblePools = useMemo(() => {
    const start = (poolsPage - 1) * PAGE_SIZE_EXPANDED;
    return sortedPools.slice(start, start + PAGE_SIZE_EXPANDED);
  }, [sortedPools, poolsPage]);

  const goToPage = (nextPage: number, maxPages: number) => {
    const clamped = Math.min(Math.max(1, nextPage), Math.max(1, maxPages));
    setPageState({ scope: currentScope, page: clamped });
  };

  const handleRefresh = () => {
    manualRefreshRef.current = true;
    setRefreshTick((tick) => tick + 1);
    onRetry?.();
  };

  const effectiveUpdatedAt = activeTab === "transactions"
    ? (tape.observedAt || null) : updatedAt ?? (poolDataFetchedAt || null);

  const tabs: Array<{
    key: BottomTabKey;
    label: string;
    Icon?: typeof ArrowLeftRight;
    useCoinGeckoIcon?: boolean;
    badge?: string;
    accentBadge?: boolean;
  }> = [
    {
      key: "positions",
      label: t("Vị thế", "Positions"),
      Icon: Briefcase,
      badge:
        activePairPositionCount > 0
          ? String(activePairPositionCount)
          : undefined,
      accentBadge: activePairPositionCount > 0,
    },
    {
      key: "transactions",
      label: t("Giao dịch", "Transactions"),
      Icon: ArrowLeftRight,
      badge: scopedTrades.length > 0 ? String(scopedTrades.length) : undefined,
    },
    {
      key: "market",
      label: t("Thị trường", "Market"),
      useCoinGeckoIcon: true,
    },
    {
      key: "security",
      label: t("An toàn", "Security"),
      Icon: ShieldCheck,
    },
    {
      key: "holders",
      label: t("Ví lớn", "Top Holders"),
      Icon: Users,
      badge: scopedHolders.length > 0 ? String(scopedHolders.length) : undefined,
    },
    {
      key: "pools",
      label: t("Pool DEX", "Pools"),
      Icon: Layers,
      badge:
        scopedRelatedPools.length > 0
          ? String(scopedRelatedPools.length)
          : undefined,
    },
  ];

  const prevLabel = t("Trang trước", "Previous page");
  const nextLabel = t("Trang sau", "Next page");
  const activePoolError = externalError || poolDataError ||
    (activeTab === "transactions" && expiredTape ? t("Bản lưu đã hết hạn. Tải lại giao dịch.", "Trade snapshot expired. Please refresh.") : null) ||
    (isCurrentPoolDataReady && unavailableTabs.includes(activeTab)
      ? t("Không tải được dữ liệu từ nhà cung cấp. Vui lòng thử lại.", "Provider data unavailable. Please retry.")
      : null);
  const isActiveTabLoading =
    activeTab === "security"
      ? scopedIntelLoading
      : activeTab === "positions" || activeTab === "market"
        ? false
        : poolDataLoading;

  const isTallSnap = snapStage === "tall";
  const snapLabel = isTallSnap
    ? t("Thu gọn bảng dữ liệu", "Collapse market data")
    : snapStage === "compact"
      ? t("Mở rộng bảng dữ liệu", "Expand market data")
      : t("Phóng to bảng dữ liệu", "Maximize market data");

  const renderInlineTabControls = (compactMode: boolean) => {
    if (activeTab === "positions") {
      return (
        <div className="flex shrink-0 items-center gap-2 text-[11px]">
          <span className="whitespace-nowrap rounded border border-border bg-surface-1 px-1.5 py-0.5 font-mono text-[10.5px] text-zinc-400">
            {tradingMode === "demo"
              ? "Demo"
              : walletPortfolio
                ? shortenAddress(walletPortfolio.address)
                : t("Ví thật", "Live")}
          </span>
          {onOpenPortfolioTab && (
            <button
              type="button"
              onClick={onOpenPortfolioTab}
              className="nodrag nopan inline-flex items-center gap-1 whitespace-nowrap text-[11px] font-medium text-zinc-400 transition-colors hover:text-accent"
            >
              <span>{t("Danh mục", "Portfolio")}</span>
              <ArrowRight className="h-3 w-3" aria-hidden="true" />
            </button>
          )}
        </div>
      );
    }

    if (activeTab === "market") {
      return (
        <div className="flex shrink-0 items-center gap-2 text-[11px] text-zinc-400">
          <span className="inline-flex items-center gap-1 font-mono text-[10.5px] text-zinc-400">
            <CoinGeckoIcon size={12} />
            <span>CoinGecko Pro</span>
          </span>
          {onRetry && (
            <button
              type="button"
              onClick={handleRefresh}
              aria-label={t("Làm mới dữ liệu thị trường", "Refresh market overview")}
              className="nodrag nopan inline-flex h-5 w-5 items-center justify-center rounded text-zinc-400 transition-colors hover:bg-surface-2 hover:text-zinc-100"
            >
              <RefreshCw className="h-3 w-3" aria-hidden="true" />
            </button>
          )}
        </div>
      );
    }

    if (activeTab === "security") {
      return (
        <div className="flex shrink-0 items-center gap-2 text-[11px] text-zinc-400">
          <span className="truncate font-mono text-[10.5px] text-zinc-500">
            {t("On-chain RPC", "On-chain RPC")}
          </span>
          <button
            type="button"
            onClick={handleRefreshIntel}
            disabled={scopedIntelLoading}
            aria-label={t("Làm mới kiểm tra an toàn", "Refresh security audit")}
            className="nodrag nopan inline-flex h-5 w-5 items-center justify-center rounded text-zinc-400 transition-colors hover:bg-surface-2 hover:text-zinc-100 disabled:opacity-40"
          >
            <RefreshCw
              className={`h-3 w-3 ${scopedIntelLoading ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
          </button>
        </div>
      );
    }

    if (activeTab === "transactions") {
      return (
        <>
          <div className="flex shrink-0 items-center gap-0.5">
            {(
              [
                { key: "all", label: t("Tất cả", "All") },
                { key: "buy", label: t("Mua", "Buys") },
                { key: "sell", label: t("Bán", "Sells") },
                {
                  key: "whale",
                  label: compactMode
                    ? t("Cá voi", "Whales")
                    : t("Cá voi ≥$10K", "Whales ≥$10K"),
                },
              ] as const
            ).map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={() => setTradeFilter(item.key)}
                className={`nodrag nopan shrink-0 whitespace-nowrap rounded-[var(--radius-control)] border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  tradeFilter === item.key
                    ? "border-border-focus bg-surface-3 text-zinc-50"
                    : "border-transparent text-zinc-400 hover:bg-surface-2 hover:text-zinc-100"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="flex min-w-0 flex-1 items-center justify-between gap-1.5 @[640px]:flex-initial @[640px]:justify-end">
            <div className="relative flex min-w-0 items-center">
              <Filter
                className="pointer-events-none absolute left-2 h-3 w-3 text-zinc-500"
                aria-hidden="true"
              />
              <input
                type="text"
                value={walletFilter}
                onChange={(e) => setWalletFilter(e.target.value)}
                placeholder={compactMode ? t("Lọc ví...", "Wallet...") : t("Lọc ví...", "Filter wallet")}
                className={`nodrag nopan h-6 rounded-[var(--radius-control)] border border-border bg-surface-1 pl-6 pr-5 font-mono text-[11px] text-zinc-200 placeholder:text-zinc-500 focus:border-border-focus focus:outline-none ${
                  compactMode ? "w-28 @[1040px]:w-36" : "w-32 @[460px]:w-36 sm:w-44"
                }`}
              />
              {walletFilter && (
                <button
                  type="button"
                  onClick={() => setWalletFilter("")}
                  aria-label={t("Xóa bộ lọc", "Clear filter")}
                  className="nodrag nopan absolute right-1.5 text-zinc-400 hover:text-zinc-100"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              )}
            </div>

            <CompactPagination
              page={tradesPage}
              totalPages={tradesTotalPages}
              onPrev={() => goToPage(tradesPage - 1, tradesTotalPages)}
              onNext={() => goToPage(tradesPage + 1, tradesTotalPages)}
              prevLabel={prevLabel}
              nextLabel={nextLabel}
            />
          </div>
        </>
      );
    }

    if (activeTab === "holders") {
      return (
        <>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 text-[11px]">
            {baseMint === SOL_MINT ? (
              <span className="truncate text-zinc-400">
                {t("Top 10 WSOL:", "Top-10 wSOL:")}{" "}
                <span className="font-mono font-semibold tabular-nums text-accent">
                  {top10HolderPct === null ? "—" : top10HolderPct.toFixed(1) + "%"}
                </span>
              </span>
            ) : (
              <span className="truncate text-zinc-400">
                {t("Top 10:", "Top 10:")}{" "}
                <span
                  className={`font-mono font-semibold tabular-nums ${
                    top10HolderPct !== null && top10HolderPct >= CONCENTRATION.high
                      ? "text-down"
                      : top10HolderPct !== null && top10HolderPct >= CONCENTRATION.elevated
                        ? "text-amber-300"
                        : "text-zinc-100"
                  }`}
                >
                  {top10HolderPct === null ? "—" : top10HolderPct.toFixed(2) + "%"}
                </span>
              </span>
            )}
            {holderSource && <span data-testid="holder-source" className="inline-flex items-center gap-1.5 truncate text-zinc-400">
              {holderSource === "CoinGecko Pro" && <CoinGeckoIcon size={14} />}
              <span>
                {holderSource} · {holderRead.slot ? "Slot " + holderRead.slot
                  : holderCurrent ? new Date(holderRead.at).toISOString().slice(11, 19) + " UTC"
                    : t("Chưa xác minh thời điểm", "Time unverified")}
              </span>
            </span>}
          </div>

          <CompactPagination
            page={holdersPage}
            totalPages={holdersTotalPages}
            onPrev={() => goToPage(holdersPage - 1, holdersTotalPages)}
            onNext={() => goToPage(holdersPage + 1, holdersTotalPages)}
            prevLabel={prevLabel}
            nextLabel={nextLabel}
          />
        </>
      );
    }

    return (
      <>
        <span className="truncate text-[11px] text-zinc-400">
          {t(
            `Pool thanh khoản ${baseSymbol} (${sortedPools.length})`,
            `${baseSymbol} DEX pools (${sortedPools.length})`
          )}
        </span>

        <CompactPagination
          page={poolsPage}
          totalPages={poolsTotalPages}
          onPrev={() => goToPage(poolsPage - 1, poolsTotalPages)}
          onNext={() => goToPage(poolsPage + 1, poolsTotalPages)}
          prevLabel={prevLabel}
          nextLabel={nextLabel}
        />
      </>
    );
  };

  return (
    <div className="@container flex h-full w-full flex-col overflow-hidden bg-surface-1">
      {/* Unified Single-Row 36px Market Data Toolbar (Tabs + Inline Filters + Utilities + Snap Chevron) */}
      <div
        className={`flex h-9 shrink-0 items-center justify-between gap-1 overflow-hidden bg-surface-0 px-1.5 @[520px]:gap-2 @[520px]:px-2.5 ${
          collapsed ? "" : "border-b border-border"
        }`}
      >
        <div
          role="tablist"
          aria-label={t("Tab dữ liệu thị trường", "Market data tabs")}
          className="daneon-scroll flex min-w-0 flex-initial items-center gap-0.5 overflow-x-auto scroll-px-2"
        >
          {tabs.map(({ key, label, Icon, useCoinGeckoIcon, badge, accentBadge }) => {
            const active = !collapsed && activeTab === key;
            return (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  if (collapsed) {
                    setActiveTab(key);
                    onExpandRequest?.();
                  } else if (activeTab === key && onCollapseRequest) {
                    onCollapseRequest();
                  } else {
                    setActiveTab(key);
                  }
                }}
                title={
                  active && onCollapseRequest
                    ? t("Nhấn lần nữa để thu gọn", "Click again to collapse")
                    : undefined
                }
                className={`nodrag nopan inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[var(--radius-control)] border px-1.5 py-1 text-[11px] font-medium transition-colors @[520px]:px-2 @[520px]:text-[11.5px] ${
                  active
                    ? "border-zinc-700 bg-surface-2 font-semibold text-zinc-100"
                    : "border-transparent text-zinc-400 hover:bg-surface-2 hover:text-zinc-100"
                }`}
              >
                {useCoinGeckoIcon ? (
                  <CoinGeckoIcon
                    size={13}
                    className="hidden shrink-0 @[520px]:inline-block"
                  />
                ) : Icon ? (
                  <Icon className="hidden h-3.5 w-3.5 shrink-0 @[520px]:inline-block" aria-hidden="true" />
                ) : null}
                <span className="whitespace-nowrap">{label}</span>
                {badge && (
                  <span
                    className={`hidden shrink-0 rounded px-1 font-mono text-[10px] tabular-nums @[460px]:inline ${
                      accentBadge
                        ? "bg-accent/15 text-accent"
                        : active
                          ? "bg-surface-3 text-zinc-200"
                          : "bg-surface-2 text-zinc-400"
                    }`}
                  >
                    {badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Inline Filters & Pagination on wide containers */}
        {!collapsed && (
          <div
            className={`hidden min-w-0 flex-1 items-center justify-end gap-2 overflow-hidden border-l border-border/60 pl-2 ${
              activeTab === "transactions"
                ? "@[960px]:flex"
                : activeTab === "holders"
                  ? "@[1040px]:flex"
                  : activeTab === "positions" || activeTab === "security" || activeTab === "market"
                    ? "@[740px]:flex"
                    : "@[780px]:flex"
            }`}
          >
            {renderInlineTabControls(true)}
          </div>
        )}

        {(isActiveTabLoading || onSnap) && (
          <div className="flex shrink-0 items-center gap-1 border-l border-border/60 pl-2">
            {isActiveTabLoading && (
              <Loader2
                className="h-3.5 w-3.5 animate-spin text-accent"
                aria-hidden="true"
              />
            )}
            {onSnap && (
              <UiTooltip content={snapLabel}>
                <button
                  type="button"
                  data-testid="bottom-pane-snap-btn"
                  data-snap-stage={snapStage}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSnap();
                  }}
                  aria-label={snapLabel}
                  className="nodrag nopan flex h-6 w-6 items-center justify-center rounded-[var(--radius-control)] text-zinc-400 transition-colors hover:bg-surface-2 hover:text-accent"
                >
                  {isTallSnap ? (
                    <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                </button>
              </UiTooltip>
            )}
          </div>
        )}
      </div>

      {/* Collapsed state keeps only the sleek 36px toolbar above */}
      {collapsed ? (
        <div
          data-testid="trades-collapsed-body"
          className="hidden"
          aria-hidden="true"
        />
      ) : (
        <>
          {/* Compact fallback filter row ONLY when container is too narrow for inline toolbar controls */}
          {(activeTab === "transactions" ||
            activeTab === "holders" ||
            activeTab === "pools") && (
            <div
              className={`flex shrink-0 items-center justify-between gap-2 overflow-hidden border-b border-border bg-surface-0 px-2.5 ${
                activeTab === "holders"
                  ? "min-h-8 py-1 @[1040px]:hidden"
                  : activeTab === "transactions"
                    ? "min-h-8 flex-wrap gap-y-1 py-1 @[960px]:hidden"
                    : "h-8 @[740px]:hidden"
              }`}
            >
              {renderInlineTabControls(false)}
            </div>
          )}

          {/* Tab Body */}
          <div className="min-h-0 flex-1 overflow-hidden">
            {/* TAB 1: POSITIONS (PAIR-SCOPED USER POSITIONS + ORDER HISTORY) */}
            {activeTab === "positions" && (
              <div className="flex h-full flex-col overflow-hidden">
                <div className="daneon-scroll min-h-0 flex-1 overflow-auto">
                  {tradingMode === "demo" ? (
                    demoPositionData.rows.length === 0 &&
                    demoPositionData.pairTrades.length === 0 ? (
                      <div className="flex h-full min-h-[112px] items-center justify-center px-4 py-3">
                        <div className="flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1.5 text-center text-xs text-zinc-400">
                          <span>
                            {t(
                              `Chưa có vị thế ${baseSymbol} · Mua hoặc bán ở bảng Hoán đổi bên phải`,
                              `No open ${baseSymbol} position · Trade via the Swap panel on the right`
                            )}
                          </span>
                          {onOpenPortfolioTab && (
                            <button
                              type="button"
                              onClick={onOpenPortfolioTab}
                              className="nodrag nopan inline-flex items-center gap-1 whitespace-nowrap font-medium text-accent/90 transition-colors hover:text-accent"
                            >
                              <span>{t("Mở Danh mục", "Open Portfolio")}</span>
                              <ArrowRight className="h-3 w-3" aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-col">
                        {demoPositionData.rows.length > 0 ? (
                          <table className="w-full border-collapse text-left font-mono text-xs tabular-nums">
                            <thead className="sticky top-0 z-10 bg-surface-2 font-sans text-[11px] text-zinc-400">
                              <tr className="border-b border-border">
                                <th
                                  scope="col"
                                  className="px-2.5 py-1.5 text-left text-[11px] font-medium uppercase tracking-wider text-zinc-400"
                                >
                                  {t("Tài sản", "Asset")}
                                </th>
                                <th
                                  scope="col"
                                  className="px-2 py-1.5 text-right text-[11px] font-medium uppercase tracking-wider text-zinc-400"
                                >
                                  {t("Số lượng", "Qty")}
                                </th>
                                <th
                                  scope="col"
                                  className="px-2 py-1.5 text-right text-[11px] font-medium uppercase tracking-wider text-zinc-400"
                                >
                                  {t("Giá vốn", "Avg Cost")}
                                </th>
                                <th
                                  scope="col"
                                  className="px-2 py-1.5 text-right text-[11px] font-medium uppercase tracking-wider text-zinc-400"
                                >
                                  {t("Giá trị", "Value")}
                                </th>
                                <th
                                  scope="col"
                                  className="px-2 py-1.5 text-right text-[11px] font-medium uppercase tracking-wider text-zinc-400"
                                >
                                  {t("Lãi/Lỗ", "PnL")}
                                </th>
                                {onOpenPortfolioTab && (
                                  <th
                                    scope="col"
                                    className="px-2.5 py-1.5 text-right text-[11px] font-medium uppercase tracking-wider text-zinc-400"
                                  >
                                    {t("Danh mục", "Portfolio")}
                                  </th>
                                )}
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-border/60">
                              {demoPositionData.rows.map((row) => (
                                <tr
                                  key={row.id}
                                  className="transition-colors hover:bg-surface-2/60"
                                >
                                  <td className="whitespace-nowrap px-2.5 py-1.5 font-sans">
                                    <div className="flex items-center gap-2">
                                      <CoinIcon
                                        symbol={row.symbol}
                                        mint={row.mint}
                                        imageUrl={
                                          !row.isDefi ? baseLogoUrl : undefined
                                        }
                                        size={18}
                                      />
                                      <span className="font-medium text-zinc-100">
                                        {row.symbol}
                                      </span>
                                      {row.tag && (
                                        <span
                                          className={`rounded border px-1.5 py-0.5 text-[10px] font-medium leading-none ${
                                            row.isDebt
                                              ? "border-down/25 bg-down/10 text-down"
                                              : "border-border bg-surface-2 text-zinc-300"
                                          }`}
                                        >
                                          {row.tag}
                                        </span>
                                      )}
                                    </div>
                                  </td>
                                  <td className="whitespace-nowrap px-2 py-1.5 text-right text-zinc-200">
                                    {formatCompactAmount(row.amount)}
                                  </td>
                                  <td className="whitespace-nowrap px-2 py-1.5 text-right text-zinc-400">
                                    {row.avgEntryPriceUsd > 0
                                      ? formatTokenPrice(row.avgEntryPriceUsd)
                                      : "—"}
                                  </td>
                                  <td
                                    className={`whitespace-nowrap px-2 py-1.5 text-right ${
                                      row.isDebt ? "text-down" : "text-zinc-100"
                                    }`}
                                  >
                                    {formatUsdCompact(row.valueUsd)}
                                  </td>
                                  <td className="whitespace-nowrap px-2 py-1.5 text-right">
                                    {row.isDebt ? (
                                      <span className="text-zinc-500">—</span>
                                    ) : (
                                      <span
                                        className={
                                          row.pnlUsd > 0.005
                                            ? "text-up"
                                            : row.pnlUsd < -0.005
                                              ? "text-down"
                                              : "text-zinc-400"
                                        }
                                      >
                                        {formatSignedUsd(row.pnlUsd)}{" "}
                                        <span className="text-[11px] opacity-85">
                                          ({formatSignedPct(row.pnlPct)})
                                        </span>
                                      </span>
                                    )}
                                  </td>
                                  {onOpenPortfolioTab && (
                                    <td className="whitespace-nowrap px-2.5 py-1.5 text-right font-sans">
                                      <button
                                        type="button"
                                        onClick={onOpenPortfolioTab}
                                        className="nodrag nopan inline-flex items-center gap-1 text-[11px] font-medium text-zinc-400 transition-colors hover:text-accent"
                                      >
                                        <span>{t("Danh mục", "Portfolio")}</span>
                                        <ArrowRight
                                          className="h-3 w-3"
                                          aria-hidden="true"
                                        />
                                      </button>
                                    </td>
                                  )}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        ) : (
                          <div className="flex items-center justify-between gap-2 border-b border-border/60 bg-surface-0/40 px-2.5 py-1.5 text-xs text-zinc-400">
                            <span>
                              {t(
                                `Không có vị thế mở ${baseSymbol}`,
                                `No open ${baseSymbol} position`
                              )}
                            </span>
                            {onOpenPortfolioTab && (
                              <button
                                type="button"
                                onClick={onOpenPortfolioTab}
                                className="nodrag nopan inline-flex items-center gap-1 whitespace-nowrap text-[11px] font-medium text-zinc-400 transition-colors hover:text-accent"
                              >
                                <span>{t("Mở Danh mục", "Open Portfolio")}</span>
                                <ArrowRight
                                  className="h-3 w-3"
                                  aria-hidden="true"
                                />
                              </button>
                            )}
                          </div>
                        )}

                        {demoPositionData.pairTrades.length > 0 && (
                          <div className="border-t border-border/70">
                            <div className="flex h-7 items-center justify-between bg-surface-0/50 px-2.5 text-[11px] font-medium text-zinc-400">
                              <span>
                                {t(
                                  `Lịch sử cặp này (${demoPositionData.pairTrades.length})`,
                                  `Pair Orders (${demoPositionData.pairTrades.length})`
                                )}
                              </span>
                              <span className="font-mono text-[10.5px] text-zinc-500">
                                Demo
                              </span>
                            </div>
                            <table className="w-full border-collapse text-left font-mono text-xs tabular-nums">
                              <thead className="border-y border-border/60 bg-surface-1 font-sans text-[10.5px] uppercase tracking-wider text-zinc-500">
                                <tr>
                                  <th scope="col" className="px-2.5 py-1 font-medium">
                                    {t("Thời gian", "Time")}
                                  </th>
                                  <th scope="col" className="px-2 py-1 font-medium">
                                    {t("Loại", "Side")}
                                  </th>
                                  <th
                                    scope="col"
                                    className="px-2 py-1 text-right font-medium"
                                  >
                                    {t("Số lượng", "Qty")}
                                  </th>
                                  <th
                                    scope="col"
                                    className="px-2 py-1 text-right font-medium"
                                  >
                                    {t("Giá trị", "Value")}
                                  </th>
                                  <th
                                    scope="col"
                                    className="px-2.5 py-1 text-right font-medium"
                                  >
                                    {t("Lãi/Lỗ chốt", "Realized PnL")}
                                  </th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-border/50">
                                {demoPositionData.pairTrades.map((tr) => {
                                  const isBuy = tr.side === "buy";
                                  const qty = isBuy ? tr.outAmountUi : tr.inAmountUi;
                                  const qtySym = isBuy
                                    ? tr.outSymbol
                                    : tr.inSymbol;
                                  const hasRealized =
                                    typeof tr.realizedPnlUsd === "number" &&
                                    Number.isFinite(tr.realizedPnlUsd);
                                  const refMs = Math.max(
                                    nowMs,
                                    Date.parse(tr.timestamp) || 0
                                  );
                                  return (
                                    <tr
                                      key={tr.id}
                                      className="transition-colors hover:bg-surface-2/50"
                                    >
                                      <td className="whitespace-nowrap px-2.5 py-1.5 text-[11px] text-zinc-400">
                                        {formatRelativeAge(
                                          tr.timestamp,
                                          refMs,
                                          locale
                                        )}
                                      </td>
                                      <td className="whitespace-nowrap px-2 py-1.5">
                                        <span
                                          className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10.5px] font-semibold leading-none ${
                                            isBuy
                                              ? "border-up/25 bg-up/10 text-up"
                                              : "border-down/25 bg-down/10 text-down"
                                          }`}
                                        >
                                          {tr.inSymbol !== "USDC" && tr.outSymbol !== "USDC" ? t("ĐỔI", "SWAP") : isBuy
                                            ? t("MUA", "BUY")
                                            : t("BÁN", "SELL")}
                                        </span>
                                      </td>
                                      <td className="whitespace-nowrap px-2 py-1.5 text-right text-zinc-200">
                                        {formatCompactAmount(qty)}{" "}
                                        <span className="font-sans text-[10.5px] text-zinc-500">
                                          {qtySym}
                                        </span>
                                      </td>
                                      <td className="whitespace-nowrap px-2 py-1.5 text-right text-zinc-200">
                                        {formatUsdCompact(tr.notionalUsd)}
                                      </td>
                                      <td className="whitespace-nowrap px-2.5 py-1.5 text-right">
                                        {hasRealized ? (
                                          <span
                                            className={
                                              (tr.realizedPnlUsd ?? 0) > 0.005
                                                ? "text-up"
                                                : (tr.realizedPnlUsd ?? 0) < -0.005
                                                  ? "text-down"
                                                  : "text-zinc-400"
                                            }
                                          >
                                            {formatSignedUsd(tr.realizedPnlUsd ?? 0)}
                                          </span>
                                        ) : (
                                          <span className="text-zinc-500">—</span>
                                        )}
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    )
                  ) : !walletPortfolio ? (
                    <div className="flex h-full min-h-[112px] items-center justify-center px-4 py-3">
                      <div className="flex flex-wrap items-center justify-center gap-2.5 text-xs text-zinc-400">
                        <span className="inline-flex items-center gap-1.5">
                          <Wallet
                            className="h-3.5 w-3.5 text-zinc-500"
                            aria-hidden="true"
                          />
                          <span>
                            {t(
                              "Chưa kết nối ví Solana",
                              "Solana wallet not connected"
                            )}
                          </span>
                        </span>
                        {onOpenWalletConnect && (
                          <button
                            type="button"
                            onClick={onOpenWalletConnect}
                            className="nodrag nopan rounded-[var(--radius-control)] border border-border bg-surface-2 px-2.5 py-1 text-[11.5px] font-medium text-zinc-100 transition-colors hover:border-border-focus hover:bg-surface-3 hover:text-accent"
                          >
                            {t("Kết nối ví", "Connect Wallet")}
                          </button>
                        )}
                      </div>
                    </div>
                  ) : livePositionData.rows.length === 0 &&
                    livePositionData.pairTrades.length === 0 ? (
                    <div className="flex h-full min-h-[112px] items-center justify-center px-4 py-3">
                      <div className="flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1.5 text-center text-xs text-zinc-400">
                        <span>
                          {t(
                            `Chưa có vị thế ${baseSymbol} · Mua hoặc bán ở bảng Hoán đổi bên phải`,
                            `No open ${baseSymbol} position · Trade via the Swap panel on the right`
                          )}
                        </span>
                        {onOpenPortfolioTab && (
                          <button
                            type="button"
                            onClick={onOpenPortfolioTab}
                            className="nodrag nopan inline-flex items-center gap-1 whitespace-nowrap font-medium text-accent/90 transition-colors hover:text-accent"
                          >
                            <span>{t("Mở Danh mục", "Open Portfolio")}</span>
                            <ArrowRight className="h-3 w-3" aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-col">
                      {livePositionData.rows.length > 0 && (
                        <table className="w-full border-collapse text-left font-mono text-xs tabular-nums">
                          <thead className="sticky top-0 z-10 bg-surface-2 font-sans text-[11px] text-zinc-400">
                            <tr className="border-b border-border">
                              <th
                                scope="col"
                                className="px-2.5 py-1.5 text-left text-[11px] font-medium uppercase tracking-wider text-zinc-400"
                              >
                                {t("Tài sản", "Asset")}
                              </th>
                              <th
                                scope="col"
                                className="px-2 py-1.5 text-right text-[11px] font-medium uppercase tracking-wider text-zinc-400"
                              >
                                {t("Số lượng", "Qty")}
                              </th>
                              <th
                                scope="col"
                                className="px-2 py-1.5 text-right text-[11px] font-medium uppercase tracking-wider text-zinc-400"
                              >
                                {t("Giá trị", "Value")}
                              </th>
                              <th
                                scope="col"
                                className="px-2 py-1.5 text-right text-[11px] font-medium uppercase tracking-wider text-zinc-400"
                              >
                                {t("% Ví", "% Wallet")}
                              </th>
                              <th
                                scope="col"
                                className="px-2.5 py-1.5 text-right text-[11px] font-medium uppercase tracking-wider text-zinc-400"
                              >
                                {t("Liên kết", "Links")}
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-border/60">
                            {livePositionData.rows.map((row) => (
                              <tr
                                key={row.id}
                                className="transition-colors hover:bg-surface-2/60"
                              >
                                <td className="whitespace-nowrap px-2.5 py-1.5 font-sans">
                                  <div className="flex items-center gap-2">
                                    <CoinIcon
                                      symbol={row.symbol}
                                      mint={row.mint}
                                      imageUrl={row.logoUrl}
                                      size={18}
                                    />
                                    <span className="font-medium text-zinc-100">
                                      {row.symbol}
                                    </span>
                                    {row.tag && (
                                      <span
                                        className={`rounded border px-1.5 py-0.5 text-[10px] font-medium leading-none ${
                                          row.isDebt
                                            ? "border-down/25 bg-down/10 text-down"
                                            : "border-border bg-surface-2 text-zinc-300"
                                        }`}
                                      >
                                        {row.tag}
                                      </span>
                                    )}
                                  </div>
                                </td>
                                <td className="whitespace-nowrap px-2 py-1.5 text-right text-zinc-200">
                                  {row.amount !== null
                                    ? formatCompactAmount(row.amount)
                                    : "—"}
                                </td>
                                <td
                                  className={`whitespace-nowrap px-2 py-1.5 text-right ${
                                    row.isDebt ? "text-down" : "text-zinc-100"
                                  }`}
                                >
                                  {formatUsdCompact(row.valueUsd)}
                                </td>
                                <td className="whitespace-nowrap px-2 py-1.5 text-right text-zinc-300">
                                  {row.sharePct !== null
                                    ? `${row.sharePct.toFixed(1)}%`
                                    : "—"}
                                </td>
                                <td className="whitespace-nowrap px-2.5 py-1.5 text-right font-sans">
                                  <div className="inline-flex items-center justify-end gap-2">
                                    {row.solscanUrl && (
                                      <a
                                        href={row.solscanUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="nodrag nopan inline-flex items-center gap-1 text-[11px] text-zinc-400 transition-colors hover:text-zinc-100"
                                      >
                                        <span>Solscan</span>
                                        <ExternalLink
                                          className="h-3 w-3"
                                          aria-hidden="true"
                                        />
                                      </a>
                                    )}
                                    {onOpenPortfolioTab && (
                                      <button
                                        type="button"
                                        onClick={onOpenPortfolioTab}
                                        className="nodrag nopan inline-flex items-center gap-1 text-[11px] font-medium text-zinc-400 transition-colors hover:text-accent"
                                      >
                                        <span>{t("Danh mục", "Portfolio")}</span>
                                        <ArrowRight
                                          className="h-3 w-3"
                                          aria-hidden="true"
                                        />
                                      </button>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}

                      {livePositionData.pairTrades.length > 0 && (
                        <div className="border-t border-border/70">
                          <div className="flex h-7 items-center justify-between bg-surface-0/50 px-2.5 text-[11px] font-medium text-zinc-400">
                            <span>
                              {t(
                                `Lịch sử cặp này (${livePositionData.pairTrades.length})`,
                                `Pair Orders (${livePositionData.pairTrades.length})`
                              )}
                            </span>
                            <span className="font-mono text-[10.5px] text-zinc-500">
                              {shortenAddress(walletPortfolio.address)}
                            </span>
                          </div>
                          <table className="w-full border-collapse text-left font-mono text-xs tabular-nums">
                            <thead className="border-y border-border/60 bg-surface-1 font-sans text-[10.5px] uppercase tracking-wider text-zinc-500">
                              <tr>
                                <th scope="col" className="px-2.5 py-1 font-medium">
                                  {t("Thời gian", "Time")}
                                </th>
                                <th scope="col" className="px-2 py-1 font-medium">
                                  {t("Loại", "Side")}
                                </th>
                                <th
                                  scope="col"
                                  className="px-2 py-1 text-right font-medium"
                                >
                                  {t("Số lượng", "Qty")}
                                </th>
                                <th
                                  scope="col"
                                  className="px-2 py-1 text-right font-medium"
                                >
                                  {t("Giá trị", "Value")}
                                </th>
                                <th
                                  scope="col"
                                  className="px-2.5 py-1 text-right font-medium"
                                >
                                  Solscan
                                </th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-border/50">
                              {livePositionData.pairTrades.map((tr) => {
                                const isBuy = tr.side === "buy";
                                const qty = isBuy ? tr.outAmountUi : tr.inAmountUi;
                                const qtySym = isBuy ? tr.outSymbol : tr.inSymbol;
                                const refMs = Math.max(
                                  nowMs,
                                  Date.parse(tr.timestamp) || 0
                                );
                                return (
                                  <tr
                                    key={tr.id}
                                    className="transition-colors hover:bg-surface-2/50"
                                  >
                                    <td className="whitespace-nowrap px-2.5 py-1.5 text-[11px] text-zinc-400">
                                      {formatRelativeAge(
                                        tr.timestamp,
                                        refMs,
                                        locale
                                      )}
                                    </td>
                                    <td className="whitespace-nowrap px-2 py-1.5">
                                      <span
                                        className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10.5px] font-semibold leading-none ${
                                          isBuy
                                            ? "border-up/25 bg-up/10 text-up"
                                            : "border-down/25 bg-down/10 text-down"
                                        }`}
                                      >
                                        {isBuy
                                          ? t("MUA", "BUY")
                                          : t("BÁN", "SELL")}
                                      </span>
                                    </td>
                                    <td className="whitespace-nowrap px-2 py-1.5 text-right text-zinc-200">
                                      {receiptMismatch(tr) && <strong className="text-down">{t("Lệch lệnh · ", "Mismatch · ")}</strong>}
                                      {tr.receipt ? "" : t("Báo giá · ", "Quote · ")}{formatCompactAmount(qty)}{" "}
                                      <span className="font-sans text-[10.5px] text-zinc-500">
                                        {qtySym}
                                      </span>
                                    </td>
                                    <td className="whitespace-nowrap px-2 py-1.5 text-right text-zinc-200">
                                      {hasUsdcFill(tr) ? "" : "≈"}{formatUsdCompact(tr.notionalUsd)}
                                    </td>
                                    <td className="whitespace-nowrap px-2.5 py-1.5 text-right">
                                      {tr.signature ? (
                                        <a
                                          href={`https://solscan.io/tx/${tr.signature}`}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          className="nodrag nopan inline-flex items-center gap-1 text-[11px] text-zinc-400 transition-colors hover:text-accent"
                                        >
                                          <span>{shortenAddress(tr.signature)}</span>
                                          <ExternalLink
                                            className="h-3 w-3"
                                            aria-hidden="true"
                                          />
                                        </a>
                                      ) : (
                                        <span className="text-zinc-500">—</span>
                                      )}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* TAB 2: TRANSACTIONS */}
            {activeTab === "transactions" && (
              <div className="flex h-full flex-col overflow-hidden">
                {scopedTrades.length > 0 && showSnapshot ? (
                  <div role="status" data-testid="trade-snapshot" className="flex h-7 shrink-0 items-center justify-between border-b border-border px-2.5 text-[11px] text-amber-300">
                    <span>{t("Giao dịch lưu lúc", "Trade snapshot")} {new Date(tape.observedAt).toLocaleTimeString([], { hour12: false })}</span>
                    <button type="button" disabled={poolDataLoading} className="underline disabled:opacity-60" onClick={() => setRefreshTick(tick => tick + 1)}>
                      {t("Tải lại", "Refresh")}
                    </button>
                  </div>
                ) : scopedTrades.length > 0 && (
                  <div className="flex h-7 shrink-0 items-center justify-between gap-2.5 border-b border-border/70 bg-surface-0/40 px-2.5 font-mono text-[11px] tabular-nums">
                    <span className="truncate text-up">
                      {t("Mua", "Buy")} {orderflowStats.buyPct}% ·{" "}
                      {formatUsdCompact(orderflowStats.buyVolUsd)}{" "}
                      <span className="text-up/75">
                        ({orderflowStats.buyCount})
                      </span>
                    </span>
                    <div
                      aria-hidden="true"
                      className="flex h-1.5 max-w-[220px] flex-1 overflow-hidden rounded-full bg-surface-3"
                    >
                      <div
                        className="h-full bg-up transition-[width] duration-300"
                        style={{ width: `${orderflowStats.buyPct}%` }}
                      />
                      <div
                        className="h-full bg-down transition-[width] duration-300"
                        style={{ width: `${100 - orderflowStats.buyPct}%` }}
                      />
                    </div>
                    <span className="truncate text-right text-down">
                      {t("Bán", "Sell")} {100 - orderflowStats.buyPct}% ·{" "}
                      {formatUsdCompact(orderflowStats.sellVolUsd)}{" "}
                      <span className="text-down/75">
                        ({orderflowStats.sellCount})
                      </span>
                    </span>
                  </div>
                )}
                <div className="daneon-scroll min-h-0 flex-1 overflow-auto">
              {visibleTrades.length === 0 ? (
                <div className="flex h-full items-center justify-center p-3">
                  <PanelState
                    status={
                      effectivePoolLoading
                        ? "loading"
                        : activePoolError
                          ? "error"
                          : "empty"
                    }
                    description={
                      activePoolError ||
                      (effectivePoolLoading
                        ? undefined
                        : t(
                            "Không có giao dịch khớp bộ lọc hiện tại.",
                            "No matching transactions for the active filter."
                          ))
                    }
                    updatedAt={activePoolError ? null : effectiveUpdatedAt}
                    onRetry={effectivePoolLoading ? undefined : handleRefresh}
                    className="max-w-sm border-0 bg-transparent"
                  />
                </div>
              ) : (
                <table className="w-full border-collapse text-left font-mono text-xs tabular-nums">
                  <thead className="sticky top-0 z-10 bg-surface-2 font-sans text-[11px] text-zinc-400">
                    <tr className="border-b border-border">
                      <SortableTh
                        label={t("Thời gian", "Time")}
                        active={tradeSort.key === "timestamp"}
                        direction={tradeSort.dir}
                        onSort={() => toggleTradeSort("timestamp")}
                        className="pl-2 @[460px]:pl-2.5"
                      />
                      <th
                        scope="col"
                        className="px-1.5 py-1.5 text-left text-[10px] font-medium uppercase tracking-normal text-zinc-400 @[460px]:px-2 @[460px]:text-[11px] @[460px]:tracking-wider"
                      >
                        {t("Loại", "Type")}
                      </th>
                      <SortableTh
                        label={t("Giá USD", "Price")}
                        active={tradeSort.key === "priceUsd"}
                        direction={tradeSort.dir}
                        onSort={() => toggleTradeSort("priceUsd")}
                        align="right"
                      />
                      <SortableTh
                        label={
                          <>
                            {t("SL", "Amt")} (
                            <span className="normal-case">{baseSymbol}</span>)
                          </>
                        }
                        active={tradeSort.key === "amount"}
                        direction={tradeSort.dir}
                        onSort={() => toggleTradeSort("amount")}
                        align="right"
                      />
                      <SortableTh
                        label={t("Tổng USD", "Total USD")}
                        active={tradeSort.key === "volumeUsd"}
                        direction={tradeSort.dir}
                        onSort={() => toggleTradeSort("volumeUsd")}
                        align="right"
                      />
                      <th
                        scope="col"
                        className="hidden px-2.5 py-1.5 text-right text-[11px] font-medium uppercase tracking-wider text-zinc-400 @[460px]:table-cell"
                      >
                        {t("Ví", "Maker")}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60">
                    {visibleTrades.map((trade, idx) => {
                      const isBuy = trade.kind === "buy";
                      const tokenAmount = isBuy
                        ? trade.toTokenAmount
                        : trade.fromTokenAmount;
                      const barWidthPct = Math.min(
                        100,
                        Math.max(4, (trade.volumeUsd / maxTradeVol) * 100)
                      );
                      return (
                        <tr
                          key={`${trade.txHash}_${idx}`}
                          className="transition-colors hover:bg-surface-2/60"
                        >
                          <td className="whitespace-nowrap px-1.5 py-1.5 text-[11px] text-zinc-400 @[460px]:px-2.5">
                            {formatRelativeAge(
                              trade.timestamp,
                              nowMs,
                              locale
                            )}
                          </td>
                          <td className="whitespace-nowrap px-1.5 py-1.5 @[460px]:px-2">
                            <span
                              className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[11px] font-semibold leading-none ${
                                isBuy
                                  ? "border-up/25 bg-up/10 text-up"
                                  : "border-down/25 bg-down/10 text-down"
                              }`}
                            >
                              {isBuy ? t("MUA", "BUY") : t("BÁN", "SELL")}
                            </span>
                            {trade.isAnomalous && (
                              <span
                                title={t(
                                  "CoinGecko gắn cờ bất thường, chưa xác định nguyên nhân",
                                  "Flagged by CoinGecko. Cause unknown."
                                )}
                                className="ml-1 rounded bg-amber-500/15 px-1.5 py-0.5 font-sans text-[11px] text-amber-300"
                              >
                                {t("Bất thường", "Anomalous")}
                              </span>
                            )}
                          </td>
                          <td
                            className={`whitespace-nowrap px-1.5 py-1.5 text-right @[460px]:px-2 ${
                              isBuy ? "text-up" : "text-down"
                            }`}
                          >
                            {formatTokenPrice(trade.priceUsd)}
                          </td>
                          <td className="whitespace-nowrap px-1.5 py-1.5 text-right text-zinc-200 @[460px]:px-2">
                            {formatCompactAmount(tokenAmount)}
                          </td>
                          <td className="relative whitespace-nowrap px-2 py-1.5 text-right @[460px]:px-3">
                            <div
                              aria-hidden="true"
                              className={`pointer-events-none absolute inset-y-[2px] right-1 rounded-[2px] ${
                                isBuy ? "bg-up/[0.09]" : "bg-down/[0.09]"
                              }`}
                              style={{ width: `calc(${barWidthPct}% * 0.82)` }}
                            />
                            <span className="relative z-10 inline-flex items-center gap-1.5 text-zinc-100">
                              {trade.isWhale && (
                                <span className="rounded bg-accent/15 px-1.5 py-0.5 font-sans text-[11px] font-medium text-accent">
                                  {t("Cá voi", "Whale")}
                                </span>
                              )}
                              {formatTradeTotalUsd(trade.volumeUsd)}
                            </span>
                          </td>
                          <td className="hidden whitespace-nowrap px-2.5 py-1.5 text-right @[460px]:table-cell">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => setWalletFilter(trade.makerAddress)}
                                title={t(
                                  "Lọc theo ví này",
                                  "Filter by maker wallet"
                                )}
                                className="nodrag nopan text-zinc-400 transition-colors hover:text-accent"
                              >
                                {shortenAddress(trade.makerAddress)}
                              </button>
                              <a
                                href={`https://solscan.io/tx/${trade.txHash}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                aria-label={t(
                                  "Xem trên Solscan",
                                  "View on Solscan"
                                )}
                                className="nodrag nopan text-zinc-500 transition-colors hover:text-zinc-100"
                              >
                                <ExternalLink
                                  className="h-3 w-3"
                                  aria-hidden="true"
                                />
                              </a>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        )}

        {/* TAB 3: MARKET OVERVIEW (COINGECKO PRO ORDERFLOW, VALUATION & LINKS) */}
        {activeTab === "market" && (
          <MarketOverviewTab
            baseSymbol={baseSymbol}
            poolDetail={poolDetail}
            coinOverview={coinOverview}
            livePriceUsd={livePriceUsd}
          />
        )}

        {/* TAB 4: SECURITY (PRE-TRADE ON-CHAIN SOLANA AUDIT) */}
        {activeTab === "security" && (
          <div className="flex h-full flex-col overflow-hidden">
            <div className="daneon-scroll min-h-0 flex-1 overflow-auto p-2">
              {!baseMint ? (
                <div className="flex h-full items-center justify-center text-xs text-zinc-400">
                  {t("Chưa có địa chỉ mint Solana.", "No Solana mint address available.")}
                </div>
              ) : (
                <div className="flex flex-col gap-1.5">
                  {/* Top Identity & Verdict Strip */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 pb-1.5">
                    <div className="flex min-w-0 items-center gap-2">
                      <CoinIcon
                        symbol={baseSymbol}
                        mint={baseMint}
                        imageUrl={baseLogoUrl}
                        size={18}
                      />
                      <span className="text-xs font-semibold text-zinc-100">
                        {baseSymbol}
                      </span>
                      {securityMetrics.verdictTier === "safe" && (
                        <span className="inline-flex items-center rounded border border-up/30 bg-up/10 px-1.5 py-0.5 text-[11px] font-medium leading-none text-up">
                          {t("An toàn", "Safe")}
                        </span>
                      )}
                      {securityMetrics.verdictTier === "caution" && (
                        <span className="inline-flex items-center rounded border border-amber-400/30 bg-amber-500/10 px-1.5 py-0.5 text-[11px] font-medium leading-none text-amber-300">
                          {t("Cảnh báo", "Caution")}
                        </span>
                      )}
                      {securityMetrics.verdictTier === "danger" && (
                        <span className="inline-flex items-center rounded border border-down/30 bg-down/10 px-1.5 py-0.5 text-[11px] font-medium leading-none text-down">
                          {t("Rủi ro cao", "High Risk")}
                        </span>
                      )}
                      {securityMetrics.verdictTier === "pending" &&
                        scopedIntelLoading && (
                          <span className="inline-flex items-center gap-1 rounded border border-border bg-surface-2 px-1.5 py-0.5 text-[11px] leading-none text-zinc-400">
                            <Loader2
                              className="h-2.5 w-2.5 animate-spin"
                              aria-hidden="true"
                            />
                            <span>{t("Đang kiểm tra…", "Auditing…")}</span>
                          </span>
                        )}
                      {scopedIntelError && !scopedIntel && (
                        <button
                          type="button"
                          onClick={handleRefreshIntel}
                          className="nodrag nopan inline-flex items-center gap-1 rounded border border-border bg-surface-2 px-1.5 py-0.5 text-[10.5px] text-amber-300 transition-colors hover:border-border-focus"
                        >
                          <RefreshCw className="h-2.5 w-2.5" aria-hidden="true" />
                          <span>{t("Thử lại", "Retry")}</span>
                        </button>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-2 font-mono text-[11px]">
                      <button
                        type="button"
                        onClick={() => void handleCopyMint()}
                        title={baseMint}
                        className="nodrag nopan inline-flex items-center gap-1 rounded border border-border bg-surface-0 px-1.5 py-0.5 text-zinc-300 transition-colors hover:border-border-focus hover:text-zinc-100"
                      >
                        <span>{shortenAddress(baseMint)}</span>
                        {copiedMint ? (
                          <Check
                            className="h-3 w-3 text-up"
                            aria-hidden="true"
                          />
                        ) : (
                          <Copy
                            className="h-3 w-3 text-zinc-500"
                            aria-hidden="true"
                          />
                        )}
                      </button>
                      <a
                        href={`https://solscan.io/token/${baseMint}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="nodrag nopan inline-flex items-center gap-1 font-sans text-[11px] font-medium text-zinc-400 transition-colors hover:text-accent"
                      >
                        <span>Solscan</span>
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    </div>
                  </div>

                  {/* Compact 3x2 On-Chain Audit Metric Grid */}
                  <div className="grid grid-cols-2 gap-1.5 @[560px]:grid-cols-3">
                    {/* 1. Mint Authority */}
                    <div className="flex flex-col gap-0.5 rounded-[var(--radius-control)] border border-border/70 bg-surface-0/60 px-2.5 py-1.5">
                      <span className="text-[10.5px] uppercase tracking-wider text-zinc-500">
                        Mint Authority
                      </span>
                      <div className="flex items-baseline justify-between gap-1.5">
                        <span
                          className={`text-xs font-medium ${
                            securityMetrics.mintAuthActive === false
                              ? "text-up"
                              : securityMetrics.mintAuthActive === true
                                ? securityMetrics.mintAlertLevel === "danger"
                                  ? "text-down"
                                  : "text-amber-300"
                                : "text-zinc-400"
                          }`}
                        >
                          {securityMetrics.mintAuthActive === false
                            ? t("Đã thu hồi", "Revoked")
                            : securityMetrics.mintAuthActive === true
                              ? t("Đang bật", "Active")
                              : "—"}
                        </span>
                        {securityMetrics.mintAuthActive === true &&
                          securityMetrics.mintAuthAddr && (
                            <span className="truncate font-mono text-[10px] text-zinc-500">
                              {shortenAddress(securityMetrics.mintAuthAddr)}
                            </span>
                          )}
                      </div>
                    </div>

                    {/* 2. Freeze Authority */}
                    <div className="flex flex-col gap-0.5 rounded-[var(--radius-control)] border border-border/70 bg-surface-0/60 px-2.5 py-1.5">
                      <span className="text-[10.5px] uppercase tracking-wider text-zinc-500">
                        Freeze Authority
                      </span>
                      <div className="flex items-baseline justify-between gap-1.5">
                        <span
                          className={`text-xs font-medium ${
                            securityMetrics.freezeAuthActive === false
                              ? "text-up"
                              : securityMetrics.freezeAuthActive === true
                                ? "text-down"
                                : "text-zinc-400"
                          }`}
                        >
                          {securityMetrics.freezeAuthActive === false
                            ? t("Đã tắt", "Disabled")
                            : securityMetrics.freezeAuthActive === true
                              ? t("Đang bật", "Active")
                              : "—"}
                        </span>
                        {securityMetrics.freezeAuthActive === true &&
                          securityMetrics.freezeAuthAddr && (
                            <span className="truncate font-mono text-[10px] text-zinc-500">
                              {shortenAddress(securityMetrics.freezeAuthAddr)}
                            </span>
                          )}
                      </div>
                    </div>

                    {/* 3. Token Standard & Extensions */}
                    <div className="flex flex-col gap-0.5 rounded-[var(--radius-control)] border border-border/70 bg-surface-0/60 px-2.5 py-1.5">
                      <span className="text-[10.5px] uppercase tracking-wider text-zinc-500">
                        {t("Chuẩn Token", "Token Standard")}
                      </span>
                      <div className="flex min-w-0 flex-col">
                        <span
                          className={`text-xs font-medium ${
                            securityMetrics.tokenProgram === "token-2022" &&
                            securityMetrics.riskyExtensions.length > 0
                              ? "text-amber-300"
                              : securityMetrics.tokenProgram
                                ? "text-zinc-200"
                                : "text-zinc-400"
                          }`}
                        >
                          {securityMetrics.tokenProgram === "token-2022"
                            ? "Token-2022"
                            : securityMetrics.tokenProgram === "spl-token"
                              ? "SPL Token"
                              : "—"}
                        </span>
                        {securityMetrics.tokenProgram && (
                          <span
                            title={
                              securityMetrics.riskyExtensions.length > 0
                                ? securityMetrics.riskyExtensions.join(", ")
                                : undefined
                            }
                            className={`truncate text-[10.5px] ${
                              securityMetrics.riskyExtensions.length > 0
                                ? "text-amber-300/90"
                                : "text-zinc-500"
                            }`}
                          >
                            {securityMetrics.riskyExtensions.length > 0
                              ? securityMetrics.riskyExtensions.join(" · ")
                              : t("Không extension rủi ro", "No risky extensions")}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* 4. Top 10 Holders */}
                    <div className="flex flex-col gap-0.5 rounded-[var(--radius-control)] border border-border/70 bg-surface-0/60 px-2.5 py-1.5">
                      <span className="text-[10.5px] uppercase tracking-wider text-zinc-500">
                        {securityMetrics.isNativeSol ? t("Top 10 tài khoản WSOL", "Top 10 WSOL accounts") : t("Top 10 nắm giữ", "Top 10 Holders")}
                      </span>
                      <div className="flex items-center justify-between gap-1.5">
                        <span
                          className={`font-mono text-xs font-semibold tabular-nums ${
                            securityMetrics.top10Pct === null
                              ? "text-zinc-400"
                              : securityMetrics.isNativeSol
                                ? "text-zinc-200"
                                : securityMetrics.top10Pct >= CONCENTRATION.high
                                  ? "text-down"
                                  : securityMetrics.top10Pct >= CONCENTRATION.elevated
                                    ? "text-amber-300"
                                    : "text-up"
                          }`}
                        >
                          {securityMetrics.top10Pct !== null
                            ? `${securityMetrics.top10Pct.toFixed(1)}%`
                            : "—"}
                        </span>
                        {securityMetrics.top10Pct !== null &&
                          (securityMetrics.top10Source === "CoinGecko Pro" ? (
                            <UiTooltip content="CoinGecko Pro">
                              <span
                                data-testid="security-top10-coingecko-badge"
                                className="inline-flex shrink-0 items-center"
                                aria-label="CoinGecko Pro"
                              >
                                <CoinGeckoIcon size={16} />
                                <span className="sr-only">CoinGecko Pro</span>
                              </span>
                            </UiTooltip>
                          ) : (
                            <span className="truncate text-[10px] text-zinc-400">
                              {securityMetrics.top10Source}
                            </span>
                          ))}
                      </div>
                    </div>

                    {/* 5. Liquidity / FDV */}
                    <div className="flex flex-col gap-0.5 rounded-[var(--radius-control)] border border-border/70 bg-surface-0/60 px-2.5 py-1.5">
                      <span className="text-[10.5px] uppercase tracking-wider text-zinc-500">
                        {t("Thanh khoản / FDV", "Liquidity / FDV")}
                      </span>
                      <div className="flex min-w-0 items-baseline justify-between gap-1.5 font-mono tabular-nums">
                        <span className="truncate text-xs font-medium text-zinc-100">
                          {securityMetrics.reserveUsd !== null
                            ? formatUsdCompact(securityMetrics.reserveUsd)
                            : "—"}{" "}
                          <span className="text-zinc-500">/</span>{" "}
                          {securityMetrics.fdvUsd !== null &&
                          securityMetrics.fdvUsd > 0
                            ? formatUsdCompact(securityMetrics.fdvUsd)
                            : "—"}
                        </span>
                        {securityMetrics.volToLiq !== null && (
                          <span className="shrink-0 text-[10px] text-zinc-500">
                            V/L {securityMetrics.volToLiq.toFixed(1)}x
                          </span>
                        )}
                      </div>
                    </div>

                    {/* 6. Pool Fee / Jupiter Slippage */}
                    <div className="flex flex-col gap-0.5 rounded-[var(--radius-control)] border border-border/70 bg-surface-0/60 px-2.5 py-1.5">
                      <span className="text-[10.5px] uppercase tracking-wider text-zinc-500">
                        {securityMetrics.jupiterImpactPct !== null
                          ? t("Trượt giá Jupiter", "Jupiter Slippage")
                          : t("Phí Pool & DEX", "Pool Fee & DEX")}
                      </span>
                      <div className="flex min-w-0 flex-col">
                        <span className="truncate font-mono text-xs font-medium tabular-nums text-zinc-200">
                          {securityMetrics.jupiterImpactPct !== null
                            ? `Jupiter ${securityMetrics.jupiterImpactPct.toFixed(2)}%`
                            : `${
                                securityMetrics.feeTierBps != null
                                  ? feePercent(securityMetrics.feeTierBps)
                                  : "—"
                              } · ${securityMetrics.dexName}`}
                        </span>
                        {(securityMetrics.anomalousTradesCount > 0 ||
                          securityMetrics.gtVerified) && (
                          <span
                            className={`truncate text-[10px] ${
                              securityMetrics.anomalousTradesCount > 0
                                ? "text-amber-300"
                                : "text-zinc-500"
                            }`}
                          >
                            {securityMetrics.anomalousTradesCount > 0
                              ? t(
                                  `${securityMetrics.anomalousTradesCount} GD bất thường gần đây`,
                                  `${securityMetrics.anomalousTradesCount} anomalous swaps`
                                )
                              : "GeckoTerminal Verified"}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* At most 2 concise actionable alerts */}
                  {securityMetrics.alerts.length > 0 && (
                    <div className="flex flex-col gap-1">
                      {securityMetrics.alerts.map((alert, idx) => (
                        <div
                          key={`${alert.level}_${idx}`}
                          title={alert.detail}
                          className={`flex items-center gap-1.5 rounded-[var(--radius-control)] border px-2 py-1 text-[11px] ${
                            alert.level === "danger"
                              ? "border-down/25 bg-down/[0.06] text-down"
                              : "border-amber-400/20 bg-amber-500/[0.06] text-amber-300"
                          }`}
                        >
                          <AlertTriangle
                            className="h-3 w-3 shrink-0"
                            aria-hidden="true"
                          />
                          <span className="truncate font-medium">
                            {alert.title}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 4: TOP HOLDERS */}
        {activeTab === "holders" && (
          <div className="flex h-full flex-col overflow-hidden">
            <div className="daneon-scroll min-h-0 flex-1 overflow-auto">
              {visibleHolders.length === 0 ? (
                <div className="flex h-full items-center justify-center p-3">
                  <PanelState
                    status={
                      effectivePoolLoading
                        ? "loading"
                        : activePoolError
                          ? "error"
                          : "empty"
                    }
                    description={
                      activePoolError ||
                      (effectivePoolLoading
                        ? undefined
                        : t(
                            "Chưa có dữ liệu phân bổ ví cho token này.",
                            "Holder distribution unavailable for this mint."
                          ))
                    }
                    updatedAt={activePoolError ? null : effectiveUpdatedAt}
                    onRetry={effectivePoolLoading ? undefined : handleRefresh}
                    className="max-w-sm border-0 bg-transparent"
                  />
                </div>
              ) : (
                <table className="w-full border-collapse text-left font-mono text-xs tabular-nums">
                  <thead className="sticky top-0 z-10 bg-surface-2 font-sans text-[11px] text-zinc-400">
                    <tr className="border-b border-border">
                      <SortableTh
                        label={t("Hạng", "#")}
                        active={holderSort.key === "rank"}
                        direction={holderSort.dir}
                        onSort={() => toggleHolderSort("rank")}
                        className="pl-2.5"
                      />
                      <th
                        scope="col"
                        className="px-2 py-1.5 text-left text-[11px] font-medium uppercase tracking-wider text-zinc-400"
                      >
                        {t("Địa chỉ ví", "Address")}
                      </th>
                      <SortableTh
                        label={t("Số lượng", "Amount")}
                        active={holderSort.key === "amount"}
                        direction={holderSort.dir}
                        onSort={() => toggleHolderSort("amount")}
                        align="right"
                      />
                      <SortableTh
                        label={t("Tỷ lệ", "% Supply")}
                        active={holderSort.key === "percentage"}
                        direction={holderSort.dir}
                        onSort={() => toggleHolderSort("percentage")}
                        align="right"
                      />
                      <SortableTh
                        label={t("Giá trị", "Value (USD)")}
                        active={holderSort.key === "valueUsd"}
                        direction={holderSort.dir}
                        onSort={() => toggleHolderSort("valueUsd")}
                        align="right"
                        className="pr-2.5"
                      />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60">
                    {visibleHolders.map((holder) => (
                      <tr
                        key={`${holder.rank}_${holder.address}`}
                        className="transition-colors hover:bg-surface-2/60"
                      >
                        <td className="px-2.5 py-1.5 text-zinc-400">
                          {holder.rank ?? "—"}
                        </td>
                        <td className="px-2.5 py-1.5">
                          <div className="flex min-w-0 items-center gap-1.5">
                            {isValidSolanaPubkey(holder.address) ? <a
                              href={`https://solscan.io/account/${holder.address}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="nodrag nopan inline-flex shrink-0 items-center gap-1 text-zinc-200 transition-colors hover:text-accent"
                            >
                              {shortenAddress(holder.address)}
                              <ExternalLink
                                className="h-3 w-3 text-zinc-500"
                                aria-hidden="true"
                              />
                            </a> : <span>{shortenAddress(holder.address)}</span>}
                            {holder.label && (
                              <span
                                title={holder.label}
                                className="max-w-[160px] truncate rounded border border-border bg-surface-2 px-1.5 py-0.5 font-sans text-[11px] text-accent"
                              >
                                {holder.label}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-2.5 py-1.5 text-right text-zinc-200">
                          {formatCompactAmount(holder.amount)}
                        </td>
                        <td className="px-2.5 py-1.5 text-right">
                          {holder.percentage === null ? "—" : (
                            <div className="inline-flex items-center justify-end gap-2">
                              <div className="h-1.5 w-16 overflow-hidden rounded-full bg-surface-0">
                                <div className="h-full rounded-full bg-accent/80" style={{ width: holder.percentage + "%" }} />
                              </div>
                              <span className="w-12 text-right text-zinc-100">{holder.percentage.toFixed(2)}%</span>
                            </div>
                          )}
                        </td>
                        <td className="px-2.5 py-1.5 text-right text-zinc-300">
                          {holder.valueUsd !== null
                            ? formatUsdCompact(holder.valueUsd)
                            : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        )}

        {/* TAB 5: POOLS & MARKETS */}
        {activeTab === "pools" && (
          <div className="@container/pools flex h-full flex-col overflow-hidden">
            <div
              tabIndex={0}
              role="region"
              aria-label={t("Bảng các pool DEX", "DEX pools table")}
              className="daneon-scroll min-h-0 flex-1 overflow-auto"
            >
              {visiblePools.length === 0 ? (
                <div className="flex h-full items-center justify-center p-3">
                  <PanelState
                    status={
                      effectivePoolLoading
                        ? "loading"
                        : activePoolError
                          ? "error"
                          : "empty"
                    }
                    description={
                      activePoolError ||
                      (effectivePoolLoading
                        ? undefined
                        : t(
                            `Không tìm thấy pool DEX khác cho ${baseSymbol}.`,
                            `No additional DEX pools found for ${baseSymbol}.`
                          ))
                    }
                    updatedAt={activePoolError ? null : effectiveUpdatedAt}
                    onRetry={effectivePoolLoading ? undefined : handleRefresh}
                    className="max-w-sm border-0 bg-transparent"
                  />
                </div>
              ) : (
                <table className="w-full border-collapse text-left font-mono text-xs tabular-nums">
                  <thead className="sticky top-0 z-10 bg-surface-2 font-sans text-[11px] text-zinc-400">
                    <tr className="border-b border-border">
                      <th
                        scope="col"
                        className="px-2 py-1.5 text-left text-[11px] font-medium uppercase tracking-wider text-zinc-400"
                      >
                        {t("Cặp", "Pair")}
                      </th>
                      <th
                        scope="col"
                        className="hidden px-2 py-1.5 text-left text-[11px] font-medium uppercase tracking-wider text-zinc-400 @[640px]/pools:table-cell"
                      >
                        {t("Sàn", "DEX")}
                      </th>
                      <SortableTh
                        label={t("Phí", "Fee")}
                        active={poolSort.key === "feeTierBps"}
                        direction={poolSort.dir}
                        onSort={() => togglePoolSort("feeTierBps")}
                        align="right"
                        className="hidden @[760px]/pools:table-cell"
                      />
                      <SortableTh
                        label={t("Giá", "Price")}
                        active={poolSort.key === "priceUsd"}
                        direction={poolSort.dir}
                        onSort={() => togglePoolSort("priceUsd")}
                        align="right"
                      />
                      <SortableTh
                        label="24h %"
                        active={poolSort.key === "priceChange24hPct"}
                        direction={poolSort.dir}
                        onSort={() => togglePoolSort("priceChange24hPct")}
                        align="right"
                        className="hidden @[580px]/pools:table-cell"
                      />
                      <SortableTh
                        label={t("KL 24h", "24h Vol")}
                        active={poolSort.key === "volume24hUsd"}
                        direction={poolSort.dir}
                        onSort={() => togglePoolSort("volume24hUsd")}
                        align="right"
                      />
                      <SortableTh
                        label="APR 24h"
                        active={poolSort.key === "apr24h"}
                        direction={poolSort.dir}
                        onSort={() => togglePoolSort("apr24h")}
                        align="right"
                      />
                      <SortableTh
                        label="TVL"
                        active={poolSort.key === "reserveUsd"}
                        direction={poolSort.dir}
                        onSort={() => togglePoolSort("reserveUsd")}
                        align="right"
                      />
                      <SortableTh
                        label={t("GD 24h", "Txns")}
                        active={poolSort.key === "txns24h"}
                        direction={poolSort.dir}
                        onSort={() => togglePoolSort("txns24h")}
                        align="right"
                        className="hidden @[920px]/pools:table-cell"
                      />
                      <th
                        scope="col"
                        className="px-2 py-1.5 text-right text-[11px] font-medium uppercase tracking-wider text-zinc-400"
                      >
                        {t("Mở", "Action")}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60">
                    {visiblePools.map((p) => {
                      const isActive = p.address === poolAddress;
                      const estApr24hPct = computePoolEstApr24hPct(p);
                      return (
                        <tr
                          key={p.address}
                          className={`transition-colors ${
                            isActive
                              ? "bg-accent/[0.06]"
                              : "hover:bg-surface-2/60"
                          }`}
                        >
                          <td className="whitespace-nowrap px-2 py-1.5 font-sans font-medium text-zinc-100">
                            <div className="leading-tight">{p.name}</div>
                            <div className="text-[10px] font-normal text-zinc-500 @[640px]/pools:hidden">
                              {p.dexName}
                              {p.feeTierBps != null && Number.isFinite(p.feeTierBps)
                                ? ` · ${feePercent(p.feeTierBps)}`
                                : ""}
                            </div>
                          </td>
                          <td className="hidden whitespace-nowrap px-2 py-1.5 font-sans text-zinc-400 @[640px]/pools:table-cell">
                            {p.dexName}
                          </td>
                          <td className="hidden whitespace-nowrap px-2 py-1.5 text-right text-zinc-400 @[760px]/pools:table-cell">
                            {feePercent(p.feeTierBps)}
                          </td>
                          <td className="whitespace-nowrap px-2 py-1.5 text-right text-zinc-200">
                            {formatTokenPrice(p.priceUsd)}
                          </td>
                          <td
                            className={`hidden whitespace-nowrap px-2 py-1.5 text-right @[580px]/pools:table-cell ${
                              p.priceChange24hPct == null ? "text-zinc-400" : p.priceChange24hPct >= 0 ? "text-up" : "text-down"
                            }`}
                          >
                            {formatSignedPct(p.priceChange24hPct)}
                          </td>
                          <td className="whitespace-nowrap px-2 py-1.5 text-right text-zinc-200">
                            {formatUsdCompact(p.volume24hUsd)}
                          </td>
                          <td
                            className={`whitespace-nowrap px-2 py-1.5 text-right ${
                              estApr24hPct !== null && estApr24hPct >= 20
                                ? "text-up"
                                : estApr24hPct !== null
                                  ? "text-zinc-200"
                                  : "text-zinc-500"
                            }`}
                          >
                            {formatEstApr24h(estApr24hPct)}
                          </td>
                          <td className="whitespace-nowrap px-2 py-1.5 text-right text-zinc-200">
                            {formatUsdCompact(p.reserveUsd)}
                          </td>
                          <td className="hidden whitespace-nowrap px-2 py-1.5 text-right text-zinc-400 @[920px]/pools:table-cell">
                            {p.txns24h?.toLocaleString("en-US") ?? "—"}
                          </td>
                          <td className="whitespace-nowrap px-2 py-1.5 text-right font-sans">
                            <div className="inline-flex items-center justify-end gap-1">
                              {isActive ? (
                                <span className="inline-flex items-center rounded-[var(--radius-control)] border border-border-focus bg-accent/12 px-1.5 py-0.5 text-[11px] font-medium text-accent">
                                  {t("Đang mở", "Active")}
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => onSelectPoolAddress(p.address)}
                                  className="nodrag nopan rounded-[var(--radius-control)] border border-border bg-surface-2 px-1.5 py-0.5 text-[11px] font-medium text-zinc-200 transition-colors hover:border-border-focus hover:bg-surface-3 hover:text-accent"
                                >
                                  {t("Chọn", "Open")}
                                </button>
                              )}
                              <a
                                href={`https://www.geckoterminal.com/solana/pools/${p.address}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={(e) => e.stopPropagation()}
                                aria-label={t(
                                  `Xem pool ${p.name} trên GeckoTerminal`,
                                  `View ${p.name} pool on GeckoTerminal`
                                )}
                                title="GeckoTerminal"
                                className="nodrag nopan inline-flex h-6 w-6 items-center justify-center rounded-[var(--radius-control)] text-zinc-400 transition-colors hover:bg-surface-2 hover:text-accent"
                              >
                                <ExternalLink
                                  className="h-3.5 w-3.5"
                                  aria-hidden="true"
                                />
                              </a>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        )}
      </div>
        </>
      )}
    </div>
  );
}

export default TerminalBottomTabs;
