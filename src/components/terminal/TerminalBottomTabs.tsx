"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  ArrowUpDown,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ExternalLink,
  Filter,
  Layers,
  Loader2,
  RefreshCw,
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

type BottomTabKey = "transactions" | "holders" | "pools";

type TradeFilterKind = "all" | "buy" | "sell" | "whale";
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

const NATIVE_WSOL_MINT = "So11111111111111111111111111111111111111112";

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
  updatedAt = null,
  isStale = false,
  onRetry,
  error: externalError = null,
  collapsed = false,
  snapStage = "normal",
  onSnap,
  onExpandRequest,
  onCollapseRequest,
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
  const [relatedPools, setRelatedPools] = useState<TerminalRelatedPool[]>([]);
  const [poolDataLoading, setPoolDataLoading] = useState(false);
  const [poolDataError, setPoolDataError] = useState<string | null>(null);
  const [poolDataFetchedAt, setPoolDataFetchedAt] = useState<number>(0);

  const isCurrentPoolDataReady =
    Boolean(activePoolKey) && loadedPoolKey === activePoolKey;
  const scopedTrades = useMemo(
    () => (isCurrentPoolDataReady ? trades : []),
    [isCurrentPoolDataReady, trades]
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

  // Fetch trades, holders & related pools when poolAddress/baseMint changes
  useEffect(() => {
    if (!poolAddress || !baseMint) return;
    const reqKey = `${poolAddress}:${baseMint}`;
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
        if (controller.signal.aborted) return;
        setTrades(Array.isArray(json.trades) ? json.trades : []);
        setHolders(Array.isArray(json.holders) ? json.holders : []);
        setRelatedPools(
          Array.isArray(json.relatedPools) ? json.relatedPools : []
        );
        setLoadedPoolKey(reqKey);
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

    void load();
    return () => controller.abort();
  }, [poolAddress, baseMint, refreshTick, t]);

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
      if (holderSort.key === "rank") return (a.rank - b.rank) * mult;
      if (holderSort.key === "amount") return (a.amount - b.amount) * mult;
      if (holderSort.key === "percentage") {
        return (a.percentage - b.percentage) * mult;
      }
      return ((a.valueUsd ?? 0) - (b.valueUsd ?? 0)) * mult;
    });
  }, [scopedHolders, holderSort]);

  const top10HolderPct = useMemo(() => {
    return scopedHolders.slice(0, 10).reduce((acc, h) => acc + (h.percentage || 0), 0);
  }, [scopedHolders]);

  const sortedPools = useMemo(() => {
    const mult = poolSort.dir === "asc" ? 1 : -1;
    return [...scopedRelatedPools].sort((a, b) => {
      const av = a[poolSort.key];
      const bv = b[poolSort.key];
      return (av - bv) * mult;
    });
  }, [scopedRelatedPools, poolSort]);

  // Pagination calculation scoped to active tab + pool + filter + sort
  const currentScope = useMemo(() => {
    if (activeTab === "transactions") {
      return `tx:${poolAddress}:${tradeFilter}:${walletFilter.trim().toLowerCase()}:${tradeSort.key}:${tradeSort.dir}`;
    }
    if (activeTab === "holders") {
      return `hd:${poolAddress}:${baseMint}:${holderSort.key}:${holderSort.dir}`;
    }
    return `pl:${poolAddress}:${baseMint}:${poolSort.key}:${poolSort.dir}`;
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
    Math.ceil(filteredTrades.length / PAGE_SIZE)
  );
  const holdersTotalPages = Math.max(
    1,
    Math.ceil(sortedHolders.length / PAGE_SIZE)
  );
  const poolsTotalPages = Math.max(1, Math.ceil(sortedPools.length / PAGE_SIZE));

  const tradesPage = Math.min(rawPage, tradesTotalPages);
  const holdersPage = Math.min(rawPage, holdersTotalPages);
  const poolsPage = Math.min(rawPage, poolsTotalPages);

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

  const goToPage = (nextPage: number, maxPages: number) => {
    const clamped = Math.min(Math.max(1, nextPage), Math.max(1, maxPages));
    setPageState({ scope: currentScope, page: clamped });
  };

  const handleRefresh = () => {
    manualRefreshRef.current = true;
    setRefreshTick((tick) => tick + 1);
    onRetry?.();
  };

  const effectiveUpdatedAt = updatedAt ?? (poolDataFetchedAt || null);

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
        detail: t(
          "Băng lệnh trực tiếp & các pool DEX",
          "Live trade tape & DEX pools"
        ),
      },
      {
        label: "CoinGecko Pro",
        href: cgUrl,
        detail: t("Top Holders & dữ liệu Solana", "Top holders & Solana data"),
      },
      {
        label: "Solscan",
        href: solscanUrl,
        detail: t(
          "Xác minh giao dịch & ví on-chain",
          "Verify on-chain txs & holders"
        ),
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
      badge: scopedTrades.length > 0 ? String(scopedTrades.length) : undefined,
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
  const activePoolError = externalError || poolDataError;

  const isTallSnap = snapStage === "tall";
  const snapLabel = isTallSnap
    ? t("Thu gọn bảng dữ liệu", "Collapse market data")
    : snapStage === "compact"
      ? t("Mở rộng bảng dữ liệu", "Expand market data")
      : t("Phóng to bảng dữ liệu", "Maximize market data");

  const renderInlineTabControls = (compactMode: boolean) => {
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

          <div className="flex shrink-0 items-center gap-1.5">
            <div className="relative flex items-center">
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
                  compactMode ? "w-28 @[1040px]:w-36" : "w-36 sm:w-44"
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
          <div className="flex min-w-0 items-center gap-2 text-[11px]">
            {baseMint === NATIVE_WSOL_MINT ? (
              <span className="truncate text-zinc-400">
                {t("Kho wSOL Top 10:", "Top-10 wSOL:")}{" "}
                <span className="font-mono font-semibold tabular-nums text-accent">
                  {top10HolderPct.toFixed(1)}%
                </span>
              </span>
            ) : (
              <span className="truncate text-zinc-400">
                {t("Top 10:", "Top 10:")}{" "}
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
            )}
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
        className={`flex h-9 shrink-0 items-center justify-between gap-2 overflow-hidden bg-surface-0/80 px-2.5 ${
          collapsed ? "" : "border-b border-border"
        }`}
      >
        <div
          role="tablist"
          aria-label={t("Tab dữ liệu thị trường", "Market data tabs")}
          className="daneon-scroll flex min-w-0 shrink-0 items-center gap-1 overflow-x-auto scroll-px-2"
        >
          {tabs.map(({ key, label, Icon, badge }) => {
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
                className={`nodrag nopan inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[var(--radius-control)] px-2.5 py-1 text-xs font-medium transition-colors ${
                  active
                    ? "bg-accent-solid font-semibold text-white"
                    : "text-zinc-400 hover:bg-surface-2 hover:text-zinc-100"
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="whitespace-nowrap">{label}</span>
                {badge && (
                  <span
                    className={`shrink-0 rounded px-1 font-mono text-[10.5px] tabular-nums ${
                      active
                        ? "bg-white/15 text-white"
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

        {/* Inline Filters & Pagination on wide desktop containers (>= 920px) — guaranteed zero collision */}
        {!collapsed && (
          <div className="hidden min-w-0 flex-1 items-center justify-end gap-2 overflow-hidden border-l border-border/60 pl-2 @[920px]:flex">
            {renderInlineTabControls(true)}
          </div>
        )}

        <div className="flex shrink-0 items-center gap-1 border-l border-border/60 pl-2">
          {poolDataLoading && (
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
          {/* Compact fallback filter row ONLY when container width < 920px (e.g. narrow laptop or AI drawer open) */}
          <div className="flex h-8 shrink-0 items-center justify-between gap-2 overflow-hidden border-b border-border bg-surface-0 px-2.5 @[920px]:hidden">
            {renderInlineTabControls(false)}
          </div>

          {/* Tab Body */}
          <div className="min-h-0 flex-1 overflow-hidden">
            {/* TAB 1: TRANSACTIONS */}
            {activeTab === "transactions" && (
              <div className="flex h-full flex-col overflow-hidden">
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
                    updatedAt={effectiveUpdatedAt}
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
                          <td className="relative whitespace-nowrap px-3 py-1.5 text-right">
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
                              {formatUsdCompact(trade.volumeUsd)}
                            </span>
                          </td>
                          <td className="whitespace-nowrap px-2.5 py-1.5 text-right">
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

        {/* TAB 2: TOP HOLDERS */}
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
                    updatedAt={effectiveUpdatedAt}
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
                          {holder.rank}
                        </td>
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
                    updatedAt={effectiveUpdatedAt}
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
                        className="hidden @[860px]/pools:table-cell"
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
                              {p.dexName} · {(p.feeTierBps / 100).toFixed(2)}%
                            </div>
                          </td>
                          <td className="hidden whitespace-nowrap px-2 py-1.5 font-sans text-zinc-400 @[640px]/pools:table-cell">
                            {p.dexName}
                          </td>
                          <td className="hidden whitespace-nowrap px-2 py-1.5 text-right text-zinc-400 @[760px]/pools:table-cell">
                            {(p.feeTierBps / 100).toFixed(2)}%
                          </td>
                          <td className="whitespace-nowrap px-2 py-1.5 text-right text-zinc-200">
                            {formatTokenPrice(p.priceUsd)}
                          </td>
                          <td
                            className={`hidden whitespace-nowrap px-2 py-1.5 text-right @[580px]/pools:table-cell ${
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
                          <td className="hidden whitespace-nowrap px-2 py-1.5 text-right text-zinc-400 @[860px]/pools:table-cell">
                            {p.txns24h.toLocaleString("en-US")}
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
