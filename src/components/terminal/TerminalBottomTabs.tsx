"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Filter,
  Globe,
  Info,
  Layers,
  Loader2,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  TrendingUp,
  Users,
  X,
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
  formatTokenPrice,
  formatUsdCompact,
} from "@/lib/format";
import { useLanguage, type Locale } from "@/lib/i18n";
import type {
  TerminalCoinOverview,
  TerminalMarketCoin,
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
  onSelectMarketCoin: (symbol: string) => void;
  updatedAt?: number | null;
  isStale?: boolean;
  onRetry?: () => void;
  compact?: boolean;
  error?: string | null;
}

type BottomTabKey =
  | "transactions"
  | "holders"
  | "pools"
  | "about"
  | "screener";

type TradeFilterKind = "all" | "buy" | "sell" | "whale";
type MarketCategoryKey = "solana-ecosystem" | "rwa" | "meme";
type SortDir = "asc" | "desc";

type TradeSortKey = "timestamp" | "priceUsd" | "amount" | "volumeUsd";
type HolderSortKey = "rank" | "amount" | "percentage" | "valueUsd";
type PoolSortKey =
  | "feeTierBps"
  | "priceUsd"
  | "priceChange24hPct"
  | "volume24hUsd"
  | "reserveUsd"
  | "txns24h";
type MarketSortKey =
  | "marketCapRank"
  | "currentPrice"
  | "priceChange1hPct"
  | "priceChange24hPct"
  | "priceChange7dPct"
  | "totalVolume"
  | "marketCap";

const PAGE_SIZE = 6;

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

function formatRelativeAge(
  iso: string,
  referenceMs: number,
  locale: Locale
): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "—";
  const diffSec = Math.max(0, Math.floor((referenceMs - ts) / 1000));
  if (diffSec < 60) return locale === "vi" ? `${diffSec}g trước` : `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return locale === "vi" ? `${diffMin}p trước` : `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return locale === "vi" ? `${diffHr}h trước` : `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  return locale === "vi" ? `${diffDay}n trước` : `${diffDay}d ago`;
}

function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "—";
  return d.toISOString().slice(0, 10);
}

function stripHtmlTags(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function SparklineSvg({
  points,
  positive,
}: {
  points: number[];
  positive: boolean;
}) {
  const polyline = useMemo(() => {
    const valid = points.filter((p) => Number.isFinite(p));
    if (valid.length < 2) return "";
    const min = Math.min(...valid);
    const max = Math.max(...valid);
    const span = max - min || 1;
    const width = 76;
    const height = 18;
    return valid
      .map((val, idx) => {
        const x = (idx / (valid.length - 1)) * width;
        const y = height - 2 - ((val - min) / span) * (height - 4);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
  }, [points]);

  if (!polyline) {
    return <span className="text-[11px] text-zinc-500">—</span>;
  }

  return (
    <svg
      viewBox="0 0 76 18"
      className="h-[18px] w-[76px] overflow-visible"
      aria-hidden="true"
    >
      <polyline
        fill="none"
        stroke={positive ? "#22c55e" : "#ef4444"}
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={polyline}
      />
    </svg>
  );
}

function SortableTh({
  label,
  active,
  direction,
  onSort,
  align = "left",
  className = "",
}: {
  label: string;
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
      className={`px-2 py-1.5 font-medium ${
        align === "right" ? "text-right" : "text-left"
      } ${className}`.trim()}
    >
      <button
        type="button"
        onClick={onSort}
        className={`nodrag nopan inline-flex items-center gap-1 rounded text-[11px] font-medium uppercase tracking-wider transition-colors ${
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
          <ArrowUpDown className="h-3 w-3 shrink-0 opacity-45" aria-hidden="true" />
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
  onSelectMarketCoin,
  updatedAt = null,
  isStale = false,
  onRetry,
  error: externalError = null,
}: TerminalBottomTabsProps) {
  const { locale, t } = useLanguage();
  const [activeTab, setActiveTab] = useState<BottomTabKey>("transactions");
  const [tradeFilter, setTradeFilter] = useState<TradeFilterKind>("all");
  const [walletFilter, setWalletFilter] = useState("");
  const [refreshTick, setRefreshTick] = useState(0);
  const manualRefreshRef = useRef(false);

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
  const [marketSort, setMarketSort] = useState<{
    key: MarketSortKey;
    dir: SortDir;
  }>({ key: "marketCapRank", dir: "asc" });

  // Scoped page state keyed by context so switching pool/filter resets to page 1 cleanly
  const [pageState, setPageState] = useState<{ scope: string; page: number }>({
    scope: "",
    page: 1,
  });

  // Pool trades + Pro top holders + related DEX pools
  const [trades, setTrades] = useState<TerminalTradeItem[]>([]);
  const [holders, setHolders] = useState<TerminalTopHolder[]>([]);
  const [relatedPools, setRelatedPools] = useState<TerminalRelatedPool[]>([]);
  const [poolDataLoading, setPoolDataLoading] = useState(false);
  const [poolDataError, setPoolDataError] = useState<string | null>(null);
  const [poolDataFetchedAt, setPoolDataFetchedAt] = useState<number>(0);

  // Solana Ecosystem Market Screener
  const [marketCategory, setMarketCategory] =
    useState<MarketCategoryKey>("solana-ecosystem");
  const [marketSearch, setMarketSearch] = useState("");
  const [marketsByCat, setMarketsByCat] = useState<
    Partial<Record<MarketCategoryKey, TerminalMarketCoin[]>>
  >({});
  const [marketsLoading, setMarketsLoading] = useState(false);
  const [marketsError, setMarketsError] = useState<string | null>(null);
  const [marketsFetchedAt, setMarketsFetchedAt] = useState<number>(0);

  // Fetch trades, holders & related pools when poolAddress/baseMint changes
  useEffect(() => {
    if (!poolAddress || !baseMint) return;
    const controller = new AbortController();

    const load = async () => {
      setPoolDataLoading(true);
      setPoolDataError(null);
      try {
        const res = await fetch(
          `/api/terminal/trades-holders?pool=${encodeURIComponent(poolAddress)}&mint=${encodeURIComponent(baseMint)}`,
          { signal: controller.signal }
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as {
          trades?: TerminalTradeItem[];
          holders?: TerminalTopHolder[];
          relatedPools?: TerminalRelatedPool[];
        };
        setTrades(Array.isArray(json.trades) ? json.trades : []);
        setHolders(Array.isArray(json.holders) ? json.holders : []);
        setRelatedPools(
          Array.isArray(json.relatedPools) ? json.relatedPools : []
        );
        setPoolDataFetchedAt(Date.now());
      } catch (err) {
        if ((err as { name?: string })?.name === "AbortError") return;
        const msg =
          err instanceof Error
            ? err.message
            : "Failed to load trades & holders";
        setPoolDataError(msg);
        if (manualRefreshRef.current) {
          toast.error(
            t("Lỗi tải dữ liệu giao dịch & ví", "Failed to refresh trades & holders"),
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

    void load();
    return () => controller.abort();
  }, [poolAddress, baseMint, refreshTick, t]);

  // Fetch CoinGecko Market Screener lazily when Screener tab is opened
  useEffect(() => {
    if (activeTab !== "screener") return;
    const controller = new AbortController();

    const loadMarkets = async () => {
      setMarketsLoading(true);
      setMarketsError(null);
      try {
        const res = await fetch(
          `/api/terminal/markets?category=${encodeURIComponent(marketCategory)}`,
          { signal: controller.signal }
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as { coins?: TerminalMarketCoin[] };
        const coins = Array.isArray(json.coins) ? json.coins : [];
        setMarketsByCat((prev) => ({ ...prev, [marketCategory]: coins }));
        setMarketsFetchedAt(Date.now());
      } catch (err) {
        if ((err as { name?: string })?.name === "AbortError") return;
        const msg =
          err instanceof Error ? err.message : "Failed to load Solana markets";
        setMarketsError(msg);
        if (manualRefreshRef.current) {
          toast.error(
            t("Lỗi tải bộ lọc thị trường", "Failed to refresh market screener"),
            { description: msg }
          );
        }
      } finally {
        manualRefreshRef.current = false;
        if (!controller.signal.aborted) {
          setMarketsLoading(false);
        }
      }
    };

    void loadMarkets();
    return () => controller.abort();
  }, [activeTab, marketCategory, refreshTick, t]);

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

  const toggleMarketSort = (key: MarketSortKey) => {
    setMarketSort((prev) =>
      prev.key === key
        ? { key, dir: prev.dir === "desc" ? "asc" : "desc" }
        : { key, dir: key === "marketCapRank" ? "asc" : "desc" }
    );
  };

  const filteredTrades = useMemo(() => {
    const q = walletFilter.trim().toLowerCase();
    const list = trades.filter((item) => {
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
  }, [trades, tradeFilter, walletFilter, tradeSort]);

  const maxTradeVol = useMemo(() => {
    let max = 1;
    for (const item of filteredTrades) {
      if (item.volumeUsd > max) max = item.volumeUsd;
    }
    return max;
  }, [filteredTrades]);

  const sortedHolders = useMemo(() => {
    const mult = holderSort.dir === "asc" ? 1 : -1;
    return [...holders.slice(0, 40)].sort((a, b) => {
      if (holderSort.key === "rank") return (a.rank - b.rank) * mult;
      if (holderSort.key === "amount") return (a.amount - b.amount) * mult;
      if (holderSort.key === "percentage") {
        return (a.percentage - b.percentage) * mult;
      }
      return ((a.valueUsd ?? 0) - (b.valueUsd ?? 0)) * mult;
    });
  }, [holders, holderSort]);

  const top10HolderPct = useMemo(() => {
    return holders.slice(0, 10).reduce((acc, h) => acc + (h.percentage || 0), 0);
  }, [holders]);

  const sortedPools = useMemo(() => {
    const mult = poolSort.dir === "asc" ? 1 : -1;
    return [...relatedPools].sort((a, b) => {
      const av = a[poolSort.key];
      const bv = b[poolSort.key];
      return (av - bv) * mult;
    });
  }, [relatedPools, poolSort]);

  const activeMarketCoins = useMemo(() => {
    const list = marketsByCat[marketCategory] ?? [];
    const q = marketSearch.trim().toLowerCase();
    const filtered = q
      ? list.filter(
          (c) =>
            c.symbol.toLowerCase().includes(q) ||
            c.name.toLowerCase().includes(q)
        )
      : list;
    const mult = marketSort.dir === "asc" ? 1 : -1;
    return [...filtered].sort((a, b) => {
      if (marketSort.key === "marketCapRank") {
        const ar = a.marketCapRank ?? 999999;
        const br = b.marketCapRank ?? 999999;
        return (ar - br) * mult;
      }
      return ((a[marketSort.key] ?? 0) - (b[marketSort.key] ?? 0)) * mult;
    });
  }, [marketsByCat, marketCategory, marketSearch, marketSort]);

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
    if (activeTab === "screener") {
      return `sc:${marketCategory}:${marketSearch.trim().toLowerCase()}:${marketSort.key}:${marketSort.dir}`;
    }
    return `ab:${poolAddress}`;
  }, [
    activeTab,
    poolAddress,
    baseMint,
    tradeFilter,
    walletFilter,
    tradeSort,
    holderSort,
    poolSort,
    marketCategory,
    marketSearch,
    marketSort,
  ]);

  const rawPage = pageState.scope === currentScope ? pageState.page : 1;

  const tradesTotalPages = Math.max(
    1,
    Math.ceil(filteredTrades.length / PAGE_SIZE)
  );
  const holdersTotalPages = Math.max(
    1,
    Math.ceil(sortedHolders.length / PAGE_SIZE)
  );
  const poolsTotalPages = Math.max(1, Math.ceil(sortedPools.length / PAGE_SIZE));
  const screenerTotalPages = Math.max(
    1,
    Math.ceil(activeMarketCoins.length / PAGE_SIZE)
  );

  const tradesPage = Math.min(rawPage, tradesTotalPages);
  const holdersPage = Math.min(rawPage, holdersTotalPages);
  const poolsPage = Math.min(rawPage, poolsTotalPages);
  const screenerPage = Math.min(rawPage, screenerTotalPages);

  const visibleTrades = useMemo(() => {
    const start = (tradesPage - 1) * PAGE_SIZE;
    return filteredTrades.slice(start, start + PAGE_SIZE);
  }, [filteredTrades, tradesPage]);

  const visibleHolders = useMemo(() => {
    const start = (holdersPage - 1) * PAGE_SIZE;
    return sortedHolders.slice(start, start + PAGE_SIZE);
  }, [sortedHolders, holdersPage]);

  const visiblePools = useMemo(() => {
    const start = (poolsPage - 1) * PAGE_SIZE;
    return sortedPools.slice(start, start + PAGE_SIZE);
  }, [sortedPools, poolsPage]);

  const visibleMarkets = useMemo(() => {
    const start = (screenerPage - 1) * PAGE_SIZE;
    return activeMarketCoins.slice(start, start + PAGE_SIZE);
  }, [activeMarketCoins, screenerPage]);

  const goToPage = (nextPage: number, maxPages: number) => {
    const clamped = Math.min(Math.max(1, nextPage), Math.max(1, maxPages));
    setPageState({ scope: currentScope, page: clamped });
  };

  const handleRefresh = () => {
    manualRefreshRef.current = true;
    setRefreshTick((tick) => tick + 1);
    onRetry?.();
  };

  // About & Tokenomics computed metrics
  const currentPrice = poolDetail?.priceUsd ?? 0;
  const low24h = coinOverview?.low24hUsd ?? null;
  const high24h = coinOverview?.high24hUsd ?? null;
  const rangePosPct = useMemo(() => {
    if (
      low24h === null ||
      high24h === null ||
      high24h <= low24h ||
      currentPrice <= 0
    ) {
      return 50;
    }
    return Math.min(
      100,
      Math.max(0, ((currentPrice - low24h) / (high24h - low24h)) * 100)
    );
  }, [low24h, high24h, currentPrice]);

  const circulatingPct = useMemo(() => {
    const circ = coinOverview?.circulatingSupply;
    const maxOrTotal = coinOverview?.maxSupply ?? coinOverview?.totalSupply;
    if (!circ || !maxOrTotal || maxOrTotal <= 0) return null;
    return Math.min(100, Math.max(0, (circ / maxOrTotal) * 100));
  }, [coinOverview]);

  const cleanDescription = useMemo(
    () =>
      coinOverview?.description ? stripHtmlTags(coinOverview.description) : null,
    [coinOverview]
  );

  const effectiveUpdatedAt =
    updatedAt ??
    (activeTab === "screener"
      ? marketsFetchedAt || null
      : poolDataFetchedAt || null);

  const provenanceSources = useMemo<ProvenancePopoverSource[]>(() => {
    const gtUrl =
      poolDetail?.geckoTerminalUrl ||
      (poolAddress
        ? `https://www.geckoterminal.com/solana/pools/${poolAddress}`
        : "https://www.geckoterminal.com/");
    const cgId = coinOverview?.coingeckoCoinId;
    const cgUrl = cgId
      ? `https://www.coingecko.com/en/coins/${encodeURIComponent(
          cgId === "wrapped-solana" ? "solana" : cgId
        )}`
      : "https://www.coingecko.com/en/categories/solana-ecosystem";
    const solscanUrl =
      poolDetail?.solscanTokenUrl ||
      (baseMint ? `https://solscan.io/token/${baseMint}` : "https://solscan.io/");

    return [
      {
        label: "GeckoTerminal",
        href: gtUrl,
        detail: t("Băng lệnh trực tiếp & các pool DEX", "Live trade tape & DEX pools"),
      },
      {
        label: "CoinGecko Pro",
        href: cgUrl,
        detail: t("Top Holders, Tokenomics & Bộ lọc Solana", "Top holders, tokenomics & screener"),
      },
      {
        label: "Solscan",
        href: solscanUrl,
        detail: t("Xác minh giao dịch & ví on-chain", "Verify on-chain txs & holders"),
      },
    ];
  }, [poolDetail, coinOverview, poolAddress, baseMint, t]);

  const tabs: Array<{
    key: BottomTabKey;
    label: string;
    Icon: typeof ArrowLeftRight;
    badge?: string;
  }> = [
    {
      key: "transactions",
      label: t("Giao dịch", "Transactions"),
      Icon: ArrowLeftRight,
      badge: trades.length > 0 ? String(trades.length) : undefined,
    },
    {
      key: "holders",
      label: t("Ví lớn", "Top Holders"),
      Icon: Users,
      badge: holders.length > 0 ? String(holders.length) : undefined,
    },
    {
      key: "pools",
      label: t("Pool DEX", "Pools"),
      Icon: Layers,
      badge: relatedPools.length > 0 ? String(relatedPools.length) : undefined,
    },
    {
      key: "about",
      label: t("Thông tin", "About"),
      Icon: Info,
    },
    {
      key: "screener",
      label: t("Bộ lọc", "Screener"),
      Icon: TrendingUp,
    },
  ];

  const prevLabel = t("Trang trước", "Previous page");
  const nextLabel = t("Trang sau", "Next page");
  const activePoolError = externalError || poolDataError;

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-surface-1">
      {/* Tab Navigation Strip — compact shrink-0 nowrap tabs fit comfortably even with AI sidebar open and scroll smoothly on narrow panes */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-1.5 overflow-hidden border-b border-border bg-surface-1 px-2">
        <div
          role="tablist"
          aria-label={t("Tab dữ liệu thị trường", "Market data tabs")}
          className="daneon-scroll flex min-w-0 flex-1 items-center gap-1 overflow-x-auto scroll-px-2"
        >
          {tabs.map(({ key, label, Icon, badge }) => {
            const active = activeTab === key;
            return (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={active}
                title={
                  key === "screener"
                    ? t("Bộ lọc Solana", "Solana Screener")
                    : label
                }
                onClick={() => setActiveTab(key)}
                className={`nodrag nopan inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[var(--radius-control)] px-2 py-1 text-xs font-medium transition-colors ${
                  active
                    ? "bg-accent/15 text-accent"
                    : "text-zinc-400 hover:bg-surface-2 hover:text-zinc-100"
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="whitespace-nowrap">{label}</span>
                {badge && (
                  <span className="shrink-0 rounded bg-surface-2 px-1 font-mono text-[11px] tabular-nums text-zinc-400">
                    {badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="flex shrink-0 items-center gap-1 border-l border-border/60 pl-1.5">
          {(poolDataLoading || marketsLoading) && (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" aria-hidden="true" />
          )}
          <ProvenancePopover
            sources={provenanceSources}
            updatedAt={effectiveUpdatedAt}
            isStale={isStale}
          />
          <UiTooltip content={t("Tải lại dữ liệu", "Refresh data")}>
            <button
              type="button"
              onClick={handleRefresh}
              aria-label={t("Tải lại dữ liệu", "Refresh data")}
              className="nodrag nopan flex h-6 w-6 items-center justify-center rounded-[var(--radius-control)] text-zinc-400 transition-colors hover:bg-surface-2 hover:text-zinc-100"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </UiTooltip>
        </div>
      </div>

      {/* Tab Body */}
      <div className="min-h-0 flex-1 overflow-hidden">
        {/* TAB 1: TRANSACTIONS */}
        {activeTab === "transactions" && (
          <div className="flex h-full flex-col overflow-hidden">
            <div className="flex h-8 shrink-0 items-center justify-between gap-2 overflow-hidden border-b border-border bg-surface-0 px-2.5">
              <div className="daneon-scroll flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
                {(
                  [
                    { key: "all", label: t("Tất cả", "All") },
                    { key: "buy", label: t("Mua", "Buys") },
                    { key: "sell", label: t("Bán", "Sells") },
                    { key: "whale", label: t("Cá voi ≥$10K", "Whales ≥$10K") },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => setTradeFilter(item.key)}
                    className={`nodrag nopan shrink-0 whitespace-nowrap rounded-[var(--radius-control)] px-2 py-0.5 text-[11px] font-medium transition-colors ${
                      tradeFilter === item.key
                        ? "bg-accent/15 text-accent"
                        : "text-zinc-400 hover:bg-surface-2 hover:text-zinc-100"
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <div className="relative flex items-center">
                  <Filter
                    className="pointer-events-none absolute left-2 h-3 w-3 text-zinc-500"
                    aria-hidden="true"
                  />
                  <input
                    type="text"
                    value={walletFilter}
                    onChange={(e) => setWalletFilter(e.target.value)}
                    placeholder={t("Lọc ví...", "Filter wallet...")}
                    className="nodrag nopan h-6 w-32 rounded-[var(--radius-control)] border border-border bg-surface-1 pl-6 pr-5 font-mono text-[11px] text-zinc-200 placeholder:text-zinc-500 focus:border-border-focus focus:outline-none sm:w-36"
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
            </div>

            <div className="daneon-scroll min-h-0 flex-1 overflow-auto">
              {visibleTrades.length === 0 ? (
                <div className="flex h-full items-center justify-center p-3">
                  <PanelState
                    status={
                      poolDataLoading
                        ? "loading"
                        : activePoolError
                          ? "error"
                          : "empty"
                    }
                    description={
                      activePoolError ||
                      (poolDataLoading
                        ? undefined
                        : t(
                            "Không có giao dịch khớp bộ lọc hiện tại.",
                            "No matching transactions for the active filter."
                          ))
                    }
                    updatedAt={effectiveUpdatedAt}
                    onRetry={poolDataLoading ? undefined : handleRefresh}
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
                        className="pl-2.5"
                      />
                      <th
                        scope="col"
                        className="px-2 py-1.5 text-left text-[11px] font-medium uppercase tracking-wider text-zinc-400"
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
                        label={`${t("SL", "Amt")} (${baseSymbol})`}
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
                        className="px-2.5 py-1.5 text-right text-[11px] font-medium uppercase tracking-wider text-zinc-400"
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
                          <td className="whitespace-nowrap px-2.5 py-1.5 text-[11px] text-zinc-400">
                            {formatRelativeAge(
                              trade.timestamp,
                              poolDataFetchedAt || Date.parse(trade.timestamp),
                              locale
                            )}
                          </td>
                          <td className="whitespace-nowrap px-2 py-1.5">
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
                              <span className="ml-1 rounded bg-amber-500/15 px-1.5 py-0.5 font-sans text-[11px] text-amber-300">
                                {t("Lạ", "Anom")}
                              </span>
                            )}
                          </td>
                          <td
                            className={`whitespace-nowrap px-2 py-1.5 text-right ${
                              isBuy ? "text-up" : "text-down"
                            }`}
                          >
                            {formatTokenPrice(trade.priceUsd)}
                          </td>
                          <td className="whitespace-nowrap px-2 py-1.5 text-right text-zinc-200">
                            {formatCompactAmount(tokenAmount)}
                          </td>
                          <td className="relative whitespace-nowrap px-2.5 py-1.5 text-right">
                            <div
                              className={`pointer-events-none absolute inset-y-0.5 right-1 rounded-sm ${
                                isBuy ? "bg-up/12" : "bg-down/12"
                              }`}
                              style={{ width: `${barWidthPct}%` }}
                            />
                            <span className="relative inline-flex items-center gap-1.5 text-zinc-100">
                              {trade.isWhale && (
                                <span className="rounded bg-accent/15 px-1.5 py-0.5 font-sans text-[11px] font-medium text-accent">
                                  {t("Cá voi", "Whale")}
                                </span>
                              )}
                              {formatUsdCompact(trade.volumeUsd)}
                            </span>
                          </td>
                          <td className="whitespace-nowrap px-2.5 py-1.5 text-right">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => setWalletFilter(trade.makerAddress)}
                                title={t("Lọc theo ví này", "Filter by maker wallet")}
                                className="nodrag nopan text-zinc-400 transition-colors hover:text-accent"
                              >
                                {shortenAddress(trade.makerAddress)}
                              </button>
                              <a
                                href={`https://solscan.io/tx/${trade.txHash}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                aria-label={t("Xem trên Solscan", "View on Solscan")}
                                className="nodrag nopan text-zinc-500 transition-colors hover:text-zinc-100"
                              >
                                <ExternalLink className="h-3 w-3" aria-hidden="true" />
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

        {/* TAB 2: TOP HOLDERS */}
        {activeTab === "holders" && (
          <div className="flex h-full flex-col overflow-hidden">
            <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-border bg-surface-0 px-2.5 text-[11px]">
              <div className="flex items-center gap-2.5">
                <span className="text-zinc-400">
                  {t("Tập trung Top 10:", "Top-10 Share:")}{" "}
                  <span
                    className={`font-mono font-semibold tabular-nums ${
                      top10HolderPct >= 55
                        ? "text-down"
                        : top10HolderPct >= 35
                          ? "text-amber-300"
                          : "text-zinc-100"
                    }`}
                  >
                    {top10HolderPct.toFixed(2)}%
                  </span>
                </span>
                <span className="text-zinc-600">·</span>
                <span className="text-zinc-400">
                  {t(
                    `${sortedHolders.length} ví lớn nhất`,
                    `${sortedHolders.length} largest wallets`
                  )}
                </span>
              </div>

              <CompactPagination
                page={holdersPage}
                totalPages={holdersTotalPages}
                onPrev={() => goToPage(holdersPage - 1, holdersTotalPages)}
                onNext={() => goToPage(holdersPage + 1, holdersTotalPages)}
                prevLabel={prevLabel}
                nextLabel={nextLabel}
              />
            </div>

            <div className="daneon-scroll min-h-0 flex-1 overflow-auto">
              {visibleHolders.length === 0 ? (
                <div className="flex h-full items-center justify-center p-3">
                  <PanelState
                    status={
                      poolDataLoading
                        ? "loading"
                        : activePoolError
                          ? "error"
                          : "empty"
                    }
                    description={
                      activePoolError ||
                      (poolDataLoading
                        ? undefined
                        : t(
                            "Chưa có dữ liệu phân bổ ví cho token này.",
                            "Holder distribution unavailable for this mint."
                          ))
                    }
                    updatedAt={effectiveUpdatedAt}
                    onRetry={poolDataLoading ? undefined : handleRefresh}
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
                        <td className="px-2.5 py-1.5 text-zinc-400">{holder.rank}</td>
                        <td className="px-2 py-1.5">
                          <div className="inline-flex items-center gap-1.5">
                            <a
                              href={`https://solscan.io/account/${holder.address}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="nodrag nopan inline-flex items-center gap-1 text-zinc-200 transition-colors hover:text-accent"
                            >
                              {shortenAddress(holder.address)}
                              <ExternalLink
                                className="h-3 w-3 text-zinc-500"
                                aria-hidden="true"
                              />
                            </a>
                            {holder.label && (
                              <span className="rounded border border-border bg-surface-2 px-1.5 py-0.5 font-sans text-[11px] text-accent">
                                {holder.label}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-2 py-1.5 text-right text-zinc-200">
                          {formatCompactAmount(holder.amount)}
                        </td>
                        <td className="px-2.5 py-1.5 text-right">
                          <div className="inline-flex items-center justify-end gap-2">
                            <div className="h-1.5 w-16 overflow-hidden rounded-full bg-surface-0">
                              <div
                                className="h-full rounded-full bg-accent/80"
                                style={{
                                  width: `${Math.min(
                                    100,
                                    Math.max(2, holder.percentage)
                                  )}%`,
                                }}
                              />
                            </div>
                            <span className="w-12 text-right text-zinc-100">
                              {holder.percentage.toFixed(2)}%
                            </span>
                          </div>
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

        {/* TAB 3: POOLS & MARKETS */}
        {activeTab === "pools" && (
          <div className="flex h-full flex-col overflow-hidden">
            <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-border bg-surface-0 px-2.5 text-[11px]">
              <span className="text-zinc-400">
                {t(
                  `Các pool thanh khoản Solana DEX cho ${baseSymbol}`,
                  `Solana DEX liquidity pools for ${baseSymbol}`
                )}{" "}
                <span className="font-mono text-zinc-500">
                  ({sortedPools.length})
                </span>
              </span>

              <CompactPagination
                page={poolsPage}
                totalPages={poolsTotalPages}
                onPrev={() => goToPage(poolsPage - 1, poolsTotalPages)}
                onNext={() => goToPage(poolsPage + 1, poolsTotalPages)}
                prevLabel={prevLabel}
                nextLabel={nextLabel}
              />
            </div>

            <div className="daneon-scroll min-h-0 flex-1 overflow-auto">
              {visiblePools.length === 0 ? (
                <div className="flex h-full items-center justify-center p-3">
                  <PanelState
                    status={
                      poolDataLoading
                        ? "loading"
                        : activePoolError
                          ? "error"
                          : "empty"
                    }
                    description={
                      activePoolError ||
                      (poolDataLoading
                        ? undefined
                        : t(
                            `Không tìm thấy pool DEX khác cho ${baseSymbol}.`,
                            `No additional DEX pools found for ${baseSymbol}.`
                          ))
                    }
                    updatedAt={effectiveUpdatedAt}
                    onRetry={poolDataLoading ? undefined : handleRefresh}
                    className="max-w-sm border-0 bg-transparent"
                  />
                </div>
              ) : (
                <table className="w-full border-collapse text-left font-mono text-xs tabular-nums">
                  <thead className="sticky top-0 z-10 bg-surface-2 font-sans text-[11px] text-zinc-400">
                    <tr className="border-b border-border">
                      <th
                        scope="col"
                        className="px-2.5 py-1.5 text-left text-[11px] font-medium uppercase tracking-wider text-zinc-400"
                      >
                        {t("Cặp", "Pair")}
                      </th>
                      <th
                        scope="col"
                        className="px-2 py-1.5 text-left text-[11px] font-medium uppercase tracking-wider text-zinc-400"
                      >
                        {t("Sàn", "DEX")}
                      </th>
                      <SortableTh
                        label={t("Phí", "Fee")}
                        active={poolSort.key === "feeTierBps"}
                        direction={poolSort.dir}
                        onSort={() => togglePoolSort("feeTierBps")}
                        align="right"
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
                      />
                      <SortableTh
                        label={t("KL 24h", "24h Vol")}
                        active={poolSort.key === "volume24hUsd"}
                        direction={poolSort.dir}
                        onSort={() => togglePoolSort("volume24hUsd")}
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
                      />
                      <th
                        scope="col"
                        className="px-2.5 py-1.5 text-right text-[11px] font-medium uppercase tracking-wider text-zinc-400"
                      >
                        {t("Mở", "Action")}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60">
                    {visiblePools.map((p) => {
                      const isActive = p.address === poolAddress;
                      return (
                        <tr
                          key={p.address}
                          className={`transition-colors ${
                            isActive ? "bg-accent/[0.06]" : "hover:bg-surface-2/60"
                          }`}
                        >
                          <td className="whitespace-nowrap px-2.5 py-1.5 font-sans font-medium text-zinc-100">
                            {p.name}
                          </td>
                          <td className="whitespace-nowrap px-2 py-1.5 font-sans text-zinc-400">
                            {p.dexName}
                          </td>
                          <td className="whitespace-nowrap px-2 py-1.5 text-right text-zinc-400">
                            {(p.feeTierBps / 100).toFixed(2)}%
                          </td>
                          <td className="whitespace-nowrap px-2 py-1.5 text-right text-zinc-200">
                            {formatTokenPrice(p.priceUsd)}
                          </td>
                          <td
                            className={`whitespace-nowrap px-2 py-1.5 text-right ${
                              p.priceChange24hPct >= 0 ? "text-up" : "text-down"
                            }`}
                          >
                            {formatSignedPct(p.priceChange24hPct)}
                          </td>
                          <td className="whitespace-nowrap px-2 py-1.5 text-right text-zinc-200">
                            {formatUsdCompact(p.volume24hUsd)}
                          </td>
                          <td className="whitespace-nowrap px-2 py-1.5 text-right text-zinc-200">
                            {formatUsdCompact(p.reserveUsd)}
                          </td>
                          <td className="whitespace-nowrap px-2 py-1.5 text-right text-zinc-400">
                            {p.txns24h.toLocaleString("en-US")}
                          </td>
                          <td className="whitespace-nowrap px-2.5 py-1.5 text-right font-sans">
                            {isActive ? (
                              <span className="inline-flex items-center rounded-[var(--radius-control)] border border-border-focus bg-accent/12 px-2 py-0.5 text-[11px] font-medium text-accent">
                                {t("Đang mở", "Active")}
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => onSelectPoolAddress(p.address)}
                                className="nodrag nopan rounded-[var(--radius-control)] border border-border bg-surface-2 px-2 py-0.5 text-[11px] font-medium text-zinc-200 transition-colors hover:border-border-focus hover:bg-surface-3 hover:text-accent"
                              >
                                {t("Chọn", "Open")}
                              </button>
                            )}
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

        {/* TAB 4: ABOUT & TOKENOMICS */}
        {activeTab === "about" && (
          <div className="daneon-scroll h-full overflow-y-auto p-2.5">
            <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-[1.2fr_1fr]">
              {/* Left Column: Identity, Categories, Description & Links */}
              <div className="flex flex-col justify-between rounded-[var(--radius-panel)] border border-border bg-surface-2 p-3">
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      {coinOverview?.imageUrl || poolDetail?.baseToken.imageUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={
                            (coinOverview?.imageUrl ||
                              poolDetail?.baseToken.imageUrl) as string
                          }
                          alt={baseSymbol}
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          className="h-6 w-6 shrink-0 rounded-full border border-border bg-surface-1 object-cover"
                        />
                      ) : (
                        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-border bg-surface-1 text-[11px] font-semibold text-accent">
                          {baseSymbol.slice(0, 2).toUpperCase()}
                        </span>
                      )}
                      <div className="flex min-w-0 items-center gap-1.5">
                        <h3 className="truncate text-sm font-semibold text-zinc-100">
                          {coinOverview?.name ||
                            poolDetail?.baseToken.name ||
                            baseSymbol}
                        </h3>
                        <span className="font-mono text-xs text-zinc-400">
                          {baseSymbol}
                        </span>
                        {coinOverview?.marketCapRank && (
                          <span className="shrink-0 rounded border border-border bg-surface-1 px-1.5 py-0.5 font-mono text-[11px] text-zinc-300">
                            #{coinOverview.marketCapRank}
                          </span>
                        )}
                      </div>
                    </div>

                    {coinOverview?.gtScore !== null &&
                      coinOverview?.gtScore !== undefined && (
                        <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-zinc-300">
                          <ShieldCheck
                            className="h-3.5 w-3.5 text-accent"
                            aria-hidden="true"
                          />
                          GT {coinOverview.gtScore.toFixed(0)}/100
                        </span>
                      )}
                  </div>

                  {coinOverview && coinOverview.categories.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {coinOverview.categories.slice(0, 4).map((cat) => (
                        <span
                          key={cat}
                          className="rounded border border-border bg-surface-1 px-2 py-0.5 text-[11px] text-zinc-300"
                        >
                          {cat}
                        </span>
                      ))}
                    </div>
                  )}

                  <p className="line-clamp-4 text-xs leading-relaxed text-zinc-400">
                    {cleanDescription ||
                      t(
                        "Token Solana on-chain được theo dõi trực tiếp qua CoinGecko Analyst Pro và nguồn DEX GeckoTerminal.",
                        "On-chain Solana token tracked live via CoinGecko Analyst Pro and GeckoTerminal DEX feeds."
                      )}
                  </p>
                </div>

                {/* Official Links */}
                <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                  {coinOverview?.links.homepage && (
                    <a
                      href={coinOverview.links.homepage}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="nodrag nopan inline-flex items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 py-1 text-[11px] text-zinc-300 transition-colors hover:border-border-focus hover:text-accent"
                    >
                      <Globe className="h-3 w-3" aria-hidden="true" />
                      {t("Trang web", "Website")}
                    </a>
                  )}
                  {coinOverview?.links.twitter && (
                    <a
                      href={coinOverview.links.twitter}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="nodrag nopan inline-flex items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 py-1 text-[11px] text-zinc-300 transition-colors hover:border-border-focus hover:text-accent"
                    >
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />X
                    </a>
                  )}
                  {coinOverview?.links.telegram && (
                    <a
                      href={coinOverview.links.telegram}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="nodrag nopan inline-flex items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 py-1 text-[11px] text-zinc-300 transition-colors hover:border-border-focus hover:text-accent"
                    >
                      <Send className="h-3 w-3" aria-hidden="true" />
                      Telegram
                    </a>
                  )}
                  {coinOverview?.links.discord && (
                    <a
                      href={coinOverview.links.discord}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="nodrag nopan inline-flex items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 py-1 text-[11px] text-zinc-300 transition-colors hover:border-border-focus hover:text-accent"
                    >
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      Discord
                    </a>
                  )}
                  <a
                    href={
                      poolDetail?.solscanTokenUrl ||
                      `https://solscan.io/token/${baseMint}`
                    }
                    target="_blank"
                    rel="noopener noreferrer"
                    className="nodrag nopan inline-flex items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 py-1 text-[11px] text-zinc-300 transition-colors hover:border-border-focus hover:text-accent"
                  >
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    Solscan
                  </a>
                </div>
              </div>

              {/* Right Column: 24h Range + Supply + ATH/ATL */}
              <div className="flex flex-col gap-2">
                <div className="rounded-[var(--radius-panel)] border border-border bg-surface-2 px-3 py-2">
                  <div className="flex items-center justify-between text-[11px] uppercase tracking-wider text-zinc-400">
                    <span>{t("Biên độ 24h", "24h Price Range")}</span>
                    <span className="font-mono text-zinc-200 tabular-nums">
                      {t("Hiện tại", "Spot")} {formatTokenPrice(currentPrice)}
                    </span>
                  </div>
                  <div className="mt-2 flex items-center gap-2 font-mono text-[11px] tabular-nums">
                    <span className="text-zinc-400">
                      {low24h !== null ? formatTokenPrice(low24h) : "—"}
                    </span>
                    <div className="relative h-1.5 flex-1 rounded-full bg-surface-0">
                      <div
                        className="absolute inset-y-0 left-0 rounded-full bg-accent/70"
                        style={{ width: `${rangePosPct}%` }}
                      />
                      <span
                        className="absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white bg-accent"
                        style={{ left: `${rangePosPct}%` }}
                      />
                    </div>
                    <span className="text-zinc-400">
                      {high24h !== null ? formatTokenPrice(high24h) : "—"}
                    </span>
                  </div>
                </div>

                <div className="rounded-[var(--radius-panel)] border border-border bg-surface-2 px-3 py-2">
                  <div className="flex items-center justify-between text-[11px] uppercase tracking-wider text-zinc-400">
                    <span>{t("Cơ cấu nguồn cung", "Supply Breakdown")}</span>
                    {circulatingPct !== null && (
                      <span className="font-mono text-accent tabular-nums">
                        {circulatingPct.toFixed(1)}%
                      </span>
                    )}
                  </div>
                  <div className="mt-1.5 grid grid-cols-3 gap-2 font-mono text-xs tabular-nums">
                    <div>
                      <div className="font-sans text-[11px] text-zinc-500">
                        {t("Lưu hành", "Circulating")}
                      </div>
                      <div className="text-zinc-100">
                        {formatCompactAmount(coinOverview?.circulatingSupply)}
                      </div>
                    </div>
                    <div>
                      <div className="font-sans text-[11px] text-zinc-500">
                        {t("Tổng cung", "Total")}
                      </div>
                      <div className="text-zinc-100">
                        {formatCompactAmount(coinOverview?.totalSupply)}
                      </div>
                    </div>
                    <div>
                      <div className="font-sans text-[11px] text-zinc-500">
                        {t("Tối đa", "Max")}
                      </div>
                      <div className="text-zinc-100">
                        {coinOverview?.maxSupply
                          ? formatCompactAmount(coinOverview.maxSupply)
                          : "∞"}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div className="rounded-[var(--radius-panel)] border border-border bg-surface-2 px-3 py-2 font-mono tabular-nums">
                    <div className="flex items-center justify-between font-sans text-[11px] uppercase tracking-wider text-zinc-400">
                      <span>{t("Đỉnh (ATH)", "ATH")}</span>
                      <span className="font-mono text-[11px] text-zinc-500">
                        {formatShortDate(coinOverview?.athDate)}
                      </span>
                    </div>
                    <div className="mt-1 flex items-baseline justify-between gap-1">
                      <span className="text-xs font-semibold text-zinc-100">
                        {coinOverview?.athUsd !== null &&
                        coinOverview?.athUsd !== undefined
                          ? formatTokenPrice(coinOverview.athUsd)
                          : "—"}
                      </span>
                      {coinOverview?.athChangePct !== null &&
                        coinOverview?.athChangePct !== undefined && (
                          <span
                            className={`text-[11px] ${
                              coinOverview.athChangePct >= 0
                                ? "text-up"
                                : "text-down"
                            }`}
                          >
                            {formatSignedPct(coinOverview.athChangePct)}
                          </span>
                        )}
                    </div>
                  </div>

                  <div className="rounded-[var(--radius-panel)] border border-border bg-surface-2 px-3 py-2 font-mono tabular-nums">
                    <div className="flex items-center justify-between font-sans text-[11px] uppercase tracking-wider text-zinc-400">
                      <span>{t("Đáy (ATL)", "ATL")}</span>
                      <span className="font-mono text-[11px] text-zinc-500">
                        {formatShortDate(coinOverview?.atlDate)}
                      </span>
                    </div>
                    <div className="mt-1 flex items-baseline justify-between gap-1">
                      <span className="text-xs font-semibold text-zinc-100">
                        {coinOverview?.atlUsd !== null &&
                        coinOverview?.atlUsd !== undefined
                          ? formatTokenPrice(coinOverview.atlUsd)
                          : "—"}
                      </span>
                      {coinOverview?.atlChangePct !== null &&
                        coinOverview?.atlChangePct !== undefined && (
                          <span className="text-[11px] text-up">
                            {formatSignedPct(coinOverview.atlChangePct)}
                          </span>
                        )}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* TAB 5: SOLANA SCREENER (MARKETS) */}
        {activeTab === "screener" && (
          <div className="flex h-full flex-col overflow-hidden">
            <div className="flex h-8 shrink-0 items-center justify-between gap-2 overflow-hidden border-b border-border bg-surface-0 px-2.5">
              <div className="daneon-scroll flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
                {(
                  [
                    {
                      key: "solana-ecosystem",
                      label: t("Hệ sinh thái Solana", "Solana Ecosystem"),
                    },
                    { key: "rwa", label: "RWA" },
                    { key: "meme", label: "Meme" },
                  ] as const
                ).map((cat) => (
                  <button
                    key={cat.key}
                    type="button"
                    onClick={() => setMarketCategory(cat.key)}
                    className={`nodrag nopan shrink-0 whitespace-nowrap rounded-[var(--radius-control)] px-2 py-0.5 text-[11px] font-medium transition-colors ${
                      marketCategory === cat.key
                        ? "bg-accent/15 text-accent"
                        : "text-zinc-400 hover:bg-surface-2 hover:text-zinc-100"
                    }`}
                  >
                    {cat.label}
                  </button>
                ))}
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <div className="relative flex items-center">
                  <Search
                    className="pointer-events-none absolute left-2 h-3 w-3 text-zinc-500"
                    aria-hidden="true"
                  />
                  <input
                    type="text"
                    value={marketSearch}
                    onChange={(e) => setMarketSearch(e.target.value)}
                    placeholder={t("Tìm coin...", "Search coin...")}
                    className="nodrag nopan h-6 w-32 rounded-[var(--radius-control)] border border-border bg-surface-1 pl-6 pr-5 text-[11px] text-zinc-200 placeholder:text-zinc-500 focus:border-border-focus focus:outline-none sm:w-36"
                  />
                  {marketSearch && (
                    <button
                      type="button"
                      onClick={() => setMarketSearch("")}
                      aria-label={t("Xóa tìm kiếm", "Clear search")}
                      className="nodrag nopan absolute right-1.5 text-zinc-400 hover:text-zinc-100"
                    >
                      <X className="h-3 w-3" aria-hidden="true" />
                    </button>
                  )}
                </div>

                <CompactPagination
                  page={screenerPage}
                  totalPages={screenerTotalPages}
                  onPrev={() => goToPage(screenerPage - 1, screenerTotalPages)}
                  onNext={() => goToPage(screenerPage + 1, screenerTotalPages)}
                  prevLabel={prevLabel}
                  nextLabel={nextLabel}
                />
              </div>
            </div>

            <div className="daneon-scroll min-h-0 flex-1 overflow-auto">
              {visibleMarkets.length === 0 ? (
                <div className="flex h-full items-center justify-center p-3">
                  <PanelState
                    status={
                      marketsLoading
                        ? "loading"
                        : marketsError
                          ? "error"
                          : "empty"
                    }
                    description={
                      marketsError ||
                      (marketsLoading
                        ? undefined
                        : t(
                            "Không tìm thấy đồng coin phù hợp.",
                            "No matching coins found."
                          ))
                    }
                    updatedAt={effectiveUpdatedAt}
                    onRetry={marketsLoading ? undefined : handleRefresh}
                    className="max-w-sm border-0 bg-transparent"
                  />
                </div>
              ) : (
                <table className="w-full border-collapse text-left font-mono text-xs tabular-nums">
                  <thead className="sticky top-0 z-10 bg-surface-2 font-sans text-[11px] text-zinc-400">
                    <tr className="border-b border-border">
                      <SortableTh
                        label={t("Hạng", "#")}
                        active={marketSort.key === "marketCapRank"}
                        direction={marketSort.dir}
                        onSort={() => toggleMarketSort("marketCapRank")}
                        className="pl-2.5"
                      />
                      <th
                        scope="col"
                        className="px-2 py-1.5 text-left text-[11px] font-medium uppercase tracking-wider text-zinc-400"
                      >
                        {t("Coin", "Coin")}
                      </th>
                      <SortableTh
                        label={t("Giá", "Price")}
                        active={marketSort.key === "currentPrice"}
                        direction={marketSort.dir}
                        onSort={() => toggleMarketSort("currentPrice")}
                        align="right"
                      />
                      <SortableTh
                        label="1h %"
                        active={marketSort.key === "priceChange1hPct"}
                        direction={marketSort.dir}
                        onSort={() => toggleMarketSort("priceChange1hPct")}
                        align="right"
                      />
                      <SortableTh
                        label="24h %"
                        active={marketSort.key === "priceChange24hPct"}
                        direction={marketSort.dir}
                        onSort={() => toggleMarketSort("priceChange24hPct")}
                        align="right"
                      />
                      <SortableTh
                        label={t("7n %", "7d %")}
                        active={marketSort.key === "priceChange7dPct"}
                        direction={marketSort.dir}
                        onSort={() => toggleMarketSort("priceChange7dPct")}
                        align="right"
                      />
                      <SortableTh
                        label={t("KL 24h", "24h Vol")}
                        active={marketSort.key === "totalVolume"}
                        direction={marketSort.dir}
                        onSort={() => toggleMarketSort("totalVolume")}
                        align="right"
                      />
                      <SortableTh
                        label={t("Vốn hóa", "MCap")}
                        active={marketSort.key === "marketCap"}
                        direction={marketSort.dir}
                        onSort={() => toggleMarketSort("marketCap")}
                        align="right"
                      />
                      <th
                        scope="col"
                        className="px-2.5 py-1.5 text-right text-[11px] font-medium uppercase tracking-wider text-zinc-400"
                      >
                        {t("7n", "7d")}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60">
                    {visibleMarkets.map((coin, idx) => (
                      <tr
                        key={coin.id}
                        onClick={() => onSelectMarketCoin(coin.symbol)}
                        className="nodrag nopan cursor-pointer transition-colors hover:bg-surface-2/70"
                      >
                        <td className="px-2.5 py-1.5 text-zinc-400">
                          {coin.marketCapRank ??
                            (screenerPage - 1) * PAGE_SIZE + idx + 1}
                        </td>
                        <td className="px-2 py-1.5 font-sans">
                          <div className="flex items-center gap-1.5">
                            {coin.image ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img
                                src={coin.image}
                                alt={coin.symbol}
                                loading="lazy"
                                referrerPolicy="no-referrer"
                                className="h-4 w-4 shrink-0 rounded-full border border-border bg-surface-2 object-cover"
                              />
                            ) : (
                              <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-surface-2 text-[11px] font-semibold text-accent">
                                {coin.symbol.slice(0, 1).toUpperCase()}
                              </span>
                            )}
                            <span className="font-semibold text-zinc-100">
                              {coin.symbol.toUpperCase()}
                            </span>
                            <span className="max-w-[110px] truncate text-[11px] text-zinc-400">
                              {coin.name}
                            </span>
                          </div>
                        </td>
                        <td className="px-2 py-1.5 text-right text-zinc-100">
                          {formatTokenPrice(coin.currentPrice)}
                        </td>
                        <td
                          className={`px-2 py-1.5 text-right ${
                            coin.priceChange1hPct >= 0 ? "text-up" : "text-down"
                          }`}
                        >
                          {formatSignedPct(coin.priceChange1hPct)}
                        </td>
                        <td
                          className={`px-2 py-1.5 text-right ${
                            coin.priceChange24hPct >= 0 ? "text-up" : "text-down"
                          }`}
                        >
                          {formatSignedPct(coin.priceChange24hPct)}
                        </td>
                        <td
                          className={`px-2 py-1.5 text-right ${
                            coin.priceChange7dPct >= 0 ? "text-up" : "text-down"
                          }`}
                        >
                          {formatSignedPct(coin.priceChange7dPct)}
                        </td>
                        <td className="px-2 py-1.5 text-right text-zinc-300">
                          {formatUsdCompact(coin.totalVolume)}
                        </td>
                        <td className="px-2 py-1.5 text-right text-zinc-200">
                          {formatUsdCompact(coin.marketCap)}
                        </td>
                        <td className="px-2.5 py-1.5 text-right">
                          <div className="inline-flex justify-end">
                            <SparklineSvg
                              points={coin.sparkline7d}
                              positive={coin.priceChange7dPct >= 0}
                            />
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default TerminalBottomTabs;
