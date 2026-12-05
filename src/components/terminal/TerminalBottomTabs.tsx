"use client";

import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeftRight,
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
}

type BottomTabKey =
  | "transactions"
  | "holders"
  | "pools"
  | "about"
  | "screener";

type TradeFilterKind = "all" | "buy" | "sell" | "whale";
type MarketCategoryKey = "solana-ecosystem" | "rwa" | "meme";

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
    return <span className="text-[10px] text-zinc-600">—</span>;
  }

  return (
    <svg
      viewBox="0 0 76 18"
      className="h-[18px] w-[76px] overflow-visible"
      aria-hidden="true"
    >
      <polyline
        fill="none"
        stroke={positive ? "#34d399" : "#fb7185"}
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={polyline}
      />
    </svg>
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
    <div className="inline-flex shrink-0 items-center gap-0.5 rounded-md border border-white/[0.08] bg-[#090a0f] px-1 py-0.5 font-mono text-[10px] tabular-nums text-zinc-300">
      <button
        type="button"
        onClick={onPrev}
        disabled={safePage <= 1}
        aria-label={prevLabel}
        className="nodrag nopan flex h-4 w-4 items-center justify-center rounded text-zinc-400 transition hover:bg-white/[0.07] hover:text-zinc-100 disabled:opacity-30"
      >
        <ChevronLeft className="h-3 w-3" />
      </button>
      <span className="min-w-[34px] text-center text-[10px] text-zinc-300">
        {safePage}/{safeTotal}
      </span>
      <button
        type="button"
        onClick={onNext}
        disabled={safePage >= safeTotal}
        aria-label={nextLabel}
        className="nodrag nopan flex h-4 w-4 items-center justify-center rounded text-zinc-400 transition hover:bg-white/[0.07] hover:text-zinc-100 disabled:opacity-30"
      >
        <ChevronRight className="h-3 w-3" />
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
}: TerminalBottomTabsProps) {
  const { locale, t } = useLanguage();
  const [activeTab, setActiveTab] = useState<BottomTabKey>("transactions");
  const [tradeFilter, setTradeFilter] = useState<TradeFilterKind>("all");
  const [walletFilter, setWalletFilter] = useState("");
  const [refreshTick, setRefreshTick] = useState(0);

  // Scoped page state keyed by context so switching pool/filter resets to page 1 cleanly without effect setState
  const [pageState, setPageState] = useState<{ scope: string; page: number }>({
    scope: "",
    page: 1,
  });

  // Pool trades + Pro top holders + related DEX pools
  const [trades, setTrades] = useState<TerminalTradeItem[]>([]);
  const [holders, setHolders] = useState<TerminalTopHolder[]>([]);
  const [relatedPools, setRelatedPools] = useState<TerminalRelatedPool[]>([]);
  const [poolDataLoading, setPoolDataLoading] = useState(false);
  const [poolDataFetchedAt, setPoolDataFetchedAt] = useState<number>(0);

  // Solana Ecosystem Market Screener
  const [marketCategory, setMarketCategory] =
    useState<MarketCategoryKey>("solana-ecosystem");
  const [marketSearch, setMarketSearch] = useState("");
  const [marketsByCat, setMarketsByCat] = useState<
    Partial<Record<MarketCategoryKey, TerminalMarketCoin[]>>
  >({});
  const [marketsLoading, setMarketsLoading] = useState(false);

  // Fetch trades, holders & related pools when poolAddress/baseMint changes
  useEffect(() => {
    if (!poolAddress || !baseMint) return;
    const controller = new AbortController();

    const load = async () => {
      setPoolDataLoading(true);
      try {
        const res = await fetch(
          `/api/terminal/trades-holders?pool=${encodeURIComponent(poolAddress)}&mint=${encodeURIComponent(baseMint)}`,
          { signal: controller.signal }
        );
        if (!res.ok) return;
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
      } finally {
        if (!controller.signal.aborted) {
          setPoolDataLoading(false);
        }
      }
    };

    void load();
    return () => controller.abort();
  }, [poolAddress, baseMint, refreshTick]);

  // Fetch CoinGecko Market Screener lazily when Screener tab is opened
  useEffect(() => {
    if (activeTab !== "screener") return;
    const controller = new AbortController();

    const loadMarkets = async () => {
      setMarketsLoading(true);
      try {
        const res = await fetch(
          `/api/terminal/markets?category=${encodeURIComponent(marketCategory)}`,
          { signal: controller.signal }
        );
        if (!res.ok) return;
        const json = (await res.json()) as { coins?: TerminalMarketCoin[] };
        const coins = Array.isArray(json.coins) ? json.coins : [];
        setMarketsByCat((prev) => ({ ...prev, [marketCategory]: coins }));
      } catch (err) {
        if ((err as { name?: string })?.name === "AbortError") return;
      } finally {
        if (!controller.signal.aborted) {
          setMarketsLoading(false);
        }
      }
    };

    void loadMarkets();
    return () => controller.abort();
  }, [activeTab, marketCategory, refreshTick]);

  const filteredTrades = useMemo(() => {
    const q = walletFilter.trim().toLowerCase();
    return trades.filter((item) => {
      if (tradeFilter === "buy" && item.kind !== "buy") return false;
      if (tradeFilter === "sell" && item.kind !== "sell") return false;
      if (tradeFilter === "whale" && !item.isWhale) return false;
      if (q && !item.makerAddress.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [trades, tradeFilter, walletFilter]);

  const maxTradeVol = useMemo(() => {
    let max = 1;
    for (const item of filteredTrades) {
      if (item.volumeUsd > max) max = item.volumeUsd;
    }
    return max;
  }, [filteredTrades]);

  const cappedHolders = useMemo(() => holders.slice(0, 40), [holders]);

  const top10HolderPct = useMemo(() => {
    return holders.slice(0, 10).reduce((acc, h) => acc + (h.percentage || 0), 0);
  }, [holders]);

  const activeMarketCoins = useMemo(() => {
    const list = marketsByCat[marketCategory] ?? [];
    const q = marketSearch.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (c) =>
        c.symbol.toLowerCase().includes(q) || c.name.toLowerCase().includes(q)
    );
  }, [marketsByCat, marketCategory, marketSearch]);

  // Pagination calculation scoped to active tab + pool + filter
  const currentScope = useMemo(() => {
    if (activeTab === "transactions") {
      return `tx:${poolAddress}:${tradeFilter}:${walletFilter.trim().toLowerCase()}`;
    }
    if (activeTab === "holders") return `hd:${poolAddress}:${baseMint}`;
    if (activeTab === "pools") return `pl:${poolAddress}:${baseMint}`;
    if (activeTab === "screener") {
      return `sc:${marketCategory}:${marketSearch.trim().toLowerCase()}`;
    }
    return `ab:${poolAddress}`;
  }, [
    activeTab,
    poolAddress,
    baseMint,
    tradeFilter,
    walletFilter,
    marketCategory,
    marketSearch,
  ]);

  const rawPage = pageState.scope === currentScope ? pageState.page : 1;

  const tradesTotalPages = Math.max(1, Math.ceil(filteredTrades.length / PAGE_SIZE));
  const holdersTotalPages = Math.max(1, Math.ceil(cappedHolders.length / PAGE_SIZE));
  const poolsTotalPages = Math.max(1, Math.ceil(relatedPools.length / PAGE_SIZE));
  const screenerTotalPages = Math.max(1, Math.ceil(activeMarketCoins.length / PAGE_SIZE));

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
    return cappedHolders.slice(start, start + PAGE_SIZE);
  }, [cappedHolders, holdersPage]);

  const visiblePools = useMemo(() => {
    const start = (poolsPage - 1) * PAGE_SIZE;
    return relatedPools.slice(start, start + PAGE_SIZE);
  }, [relatedPools, poolsPage]);

  const visibleMarkets = useMemo(() => {
    const start = (screenerPage - 1) * PAGE_SIZE;
    return activeMarketCoins.slice(start, start + PAGE_SIZE);
  }, [activeMarketCoins, screenerPage]);

  const goToPage = (nextPage: number, maxPages: number) => {
    const clamped = Math.min(Math.max(1, nextPage), Math.max(1, maxPages));
    setPageState({ scope: currentScope, page: clamped });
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
    () => (coinOverview?.description ? stripHtmlTags(coinOverview.description) : null),
    [coinOverview]
  );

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
      label: t("Ví nắm giữ lớn", "Top Holders"),
      Icon: Users,
      badge: holders.length > 0 ? String(holders.length) : undefined,
    },
    {
      key: "pools",
      label: t("Pool & Sàn DEX", "Pools & Markets"),
      Icon: Layers,
      badge: relatedPools.length > 0 ? String(relatedPools.length) : undefined,
    },
    {
      key: "about",
      label: t("Thông tin & Tokenomics", "About & Tokenomics"),
      Icon: Info,
    },
    {
      key: "screener",
      label: t("Bộ lọc Solana", "Solana Screener"),
      Icon: TrendingUp,
    },
  ];

  const prevLabel = t("Trang trước", "Previous page");
  const nextLabel = t("Trang sau", "Next page");

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-[#090a0f]">
      {/* Tab Navigation Strip (32px, zero scrollbars) */}
      <div className="flex h-8 shrink-0 items-center justify-between gap-2 overflow-hidden border-b border-white/[0.07] bg-[#0c0e15] px-2.5">
        <div className="flex min-w-0 items-center gap-1 overflow-hidden">
          {tabs.map(({ key, label, Icon, badge }) => {
            const active = activeTab === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => setActiveTab(key)}
                className={`nodrag nopan inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                  active
                    ? "bg-white/[0.08] text-zinc-100"
                    : "text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200"
                }`}
              >
                <Icon className="h-3 w-3 text-zinc-400" />
                <span>{label}</span>
                {badge && (
                  <span className="rounded bg-white/[0.07] px-1 font-mono text-[9.5px] tabular-nums text-zinc-400">
                    {badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {(poolDataLoading || marketsLoading) && (
            <Loader2 className="h-3 w-3 animate-spin text-sky-400" />
          )}
          <button
            type="button"
            onClick={() => setRefreshTick((tick) => tick + 1)}
            title={t("Tải lại dữ liệu tab", "Refresh tab data")}
            className="nodrag nopan flex h-6 w-6 items-center justify-center rounded text-zinc-400 transition-colors hover:bg-white/[0.05] hover:text-zinc-200"
          >
            <RefreshCw className="h-3 w-3" />
          </button>
        </div>
      </div>

      {/* Tab Body (strictly overflow-hidden, zero vertical scrollbars) */}
      <div className="min-h-0 flex-1 overflow-hidden">
        {/* TAB 1: TRANSACTIONS (6 rows/page + Pagination) */}
        {activeTab === "transactions" && (
          <div className="flex h-full flex-col overflow-hidden">
            <div className="flex h-7 shrink-0 items-center justify-between gap-2 border-b border-white/[0.05] bg-[#0b0d13] px-2.5">
              <div className="flex items-center gap-1">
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
                    className={`nodrag nopan rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                      tradeFilter === item.key
                        ? "bg-sky-500/15 text-sky-300"
                        : "text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-200"
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2">
                <div className="relative flex items-center">
                  <Filter className="pointer-events-none absolute left-2 h-2.5 w-2.5 text-zinc-500" />
                  <input
                    type="text"
                    value={walletFilter}
                    onChange={(e) => setWalletFilter(e.target.value)}
                    placeholder={t("Lọc địa chỉ ví...", "Filter maker wallet...")}
                    className="nodrag nopan h-5 w-36 rounded border border-white/[0.08] bg-[#090a0f] pl-5 pr-5 font-mono text-[10px] text-zinc-200 placeholder:text-zinc-600 focus:border-sky-400/50 focus:outline-none"
                  />
                  {walletFilter && (
                    <button
                      type="button"
                      onClick={() => setWalletFilter("")}
                      className="nodrag nopan absolute right-1 text-zinc-500 hover:text-zinc-200"
                    >
                      <X className="h-2.5 w-2.5" />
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

            <div className="min-h-0 flex-1 overflow-hidden">
              <table className="w-full border-collapse text-left font-mono text-[11px] tabular-nums">
                <thead className="bg-[#0d1017] font-sans text-[10px] uppercase tracking-wider text-zinc-500">
                  <tr className="border-b border-white/[0.06]">
                    <th className="px-2.5 py-1 font-medium">{t("Thời gian", "Time")}</th>
                    <th className="px-2 py-1 font-medium">{t("Loại", "Type")}</th>
                    <th className="px-2 py-1 text-right font-medium">{t("Giá USD", "Price USD")}</th>
                    <th className="px-2 py-1 text-right font-medium">
                      {t("Số lượng", "Amount")} ({baseSymbol})
                    </th>
                    <th className="px-2.5 py-1 text-right font-medium">{t("Tổng USD", "Total USD")}</th>
                    <th className="px-2.5 py-1 text-right font-medium">{t("Ví giao dịch", "Maker")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.04]">
                  {visibleTrades.length === 0 ? (
                    <tr>
                      <td
                        colSpan={6}
                        className="px-4 py-8 text-center font-sans text-xs text-zinc-500"
                      >
                        {poolDataLoading
                          ? t("Đang tải lệnh giao dịch Solana DEX...", "Loading live Solana DEX swaps...")
                          : t(
                              "Không có giao dịch khớp bộ lọc hiện tại.",
                              "No matching transactions for the active filter."
                            )}
                      </td>
                    </tr>
                  ) : (
                    visibleTrades.map((trade, idx) => {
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
                          className="transition-colors hover:bg-white/[0.025]"
                        >
                          <td className="whitespace-nowrap px-2.5 py-1 text-zinc-400">
                            {formatRelativeAge(
                              trade.timestamp,
                              poolDataFetchedAt || Date.parse(trade.timestamp),
                              locale
                            )}
                          </td>
                          <td className="whitespace-nowrap px-2 py-1">
                            <span
                              className={`inline-flex items-center gap-1 rounded border px-1.5 py-0 text-[9.5px] font-semibold leading-4 ${
                                isBuy
                                  ? "border-emerald-500/25 bg-emerald-500/10 text-emerald-400"
                                  : "border-rose-500/25 bg-rose-500/10 text-rose-400"
                              }`}
                            >
                              {isBuy ? t("MUA", "BUY") : t("BÁN", "SELL")}
                            </span>
                            {trade.isAnomalous && (
                              <span className="ml-1 rounded bg-amber-500/15 px-1 font-sans text-[9px] text-amber-300">
                                {t("BẤT THƯỜNG", "ANOM")}
                              </span>
                            )}
                          </td>
                          <td
                            className={`whitespace-nowrap px-2 py-1 text-right ${
                              isBuy ? "text-emerald-300" : "text-rose-300"
                            }`}
                          >
                            {formatTokenPrice(trade.priceUsd)}
                          </td>
                          <td className="whitespace-nowrap px-2 py-1 text-right text-zinc-200">
                            {formatCompactAmount(tokenAmount)}
                          </td>
                          <td className="relative whitespace-nowrap px-2.5 py-1 text-right">
                            <div
                              className={`pointer-events-none absolute inset-y-0.5 right-1 rounded-sm ${
                                isBuy ? "bg-emerald-500/12" : "bg-rose-500/12"
                              }`}
                              style={{ width: `${barWidthPct}%` }}
                            />
                            <span className="relative inline-flex items-center gap-1 text-zinc-100">
                              {trade.isWhale && (
                                <span className="rounded bg-sky-500/15 px-1 font-sans text-[9px] font-semibold text-sky-300">
                                  {t("CÁ VOI", "WHALE")}
                                </span>
                              )}
                              {formatUsdCompact(trade.volumeUsd)}
                            </span>
                          </td>
                          <td className="whitespace-nowrap px-2.5 py-1 text-right">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => setWalletFilter(trade.makerAddress)}
                                title={t("Lọc theo ví này", "Filter by maker wallet")}
                                className="nodrag nopan text-zinc-400 hover:text-sky-300"
                              >
                                {shortenAddress(trade.makerAddress)}
                              </button>
                              <a
                                href={`https://solscan.io/tx/${trade.txHash}`}
                                target="_blank"
                                rel="noreferrer"
                                title={t("Xem trên Solscan", "View on Solscan")}
                                className="nodrag nopan text-zinc-500 hover:text-zinc-200"
                              >
                                <ExternalLink className="h-2.5 w-2.5" />
                              </a>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 2: TOP HOLDERS (6 rows/page + Pagination) */}
        {activeTab === "holders" && (
          <div className="flex h-full flex-col overflow-hidden">
            <div className="flex h-7 shrink-0 items-center justify-between gap-2 border-b border-white/[0.05] bg-[#0b0d13] px-2.5 text-[10.5px]">
              <div className="flex items-center gap-2.5">
                <span className="text-zinc-400">
                  {t("Tập trung Top 10:", "Top-10 Concentration:")}{" "}
                  <span
                    className={`font-mono font-semibold tabular-nums ${
                      top10HolderPct >= 55
                        ? "text-rose-400"
                        : top10HolderPct >= 35
                          ? "text-amber-300"
                          : "text-emerald-400"
                    }`}
                  >
                    {top10HolderPct.toFixed(2)}%
                  </span>
                </span>
                <span className="text-zinc-700">·</span>
                <span className="text-zinc-500">
                  {t(
                    `${cappedHolders.length} ví lớn nhất`,
                    `${cappedHolders.length} largest wallets`
                  )}
                </span>
                <span className="hidden rounded border border-white/[0.07] bg-white/[0.03] px-1.5 py-0 text-[9.5px] text-zinc-400 sm:inline">
                  CoinGecko Pro / Solana RPC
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

            <div className="min-h-0 flex-1 overflow-hidden">
              <table className="w-full border-collapse text-left font-mono text-[11px] tabular-nums">
                <thead className="bg-[#0d1017] font-sans text-[10px] uppercase tracking-wider text-zinc-500">
                  <tr className="border-b border-white/[0.06]">
                    <th className="px-2.5 py-1 font-medium">{t("Hạng", "#")}</th>
                    <th className="px-2 py-1 font-medium">{t("Địa chỉ ví", "Address")}</th>
                    <th className="px-2 py-1 text-right font-medium">{t("Số lượng", "Amount")}</th>
                    <th className="px-2.5 py-1 text-right font-medium">{t("Tỷ lệ nắm giữ", "% Supply")}</th>
                    <th className="px-2.5 py-1 text-right font-medium">{t("Giá trị", "Value (USD)")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.04]">
                  {visibleHolders.length === 0 ? (
                    <tr>
                      <td
                        colSpan={5}
                        className="px-4 py-8 text-center font-sans text-xs text-zinc-500"
                      >
                        {poolDataLoading
                          ? t(
                              "Đang tải danh sách ví lớn từ CoinGecko Pro...",
                              "Fetching Top Holders from CoinGecko Pro..."
                            )
                          : t(
                              "Chưa có dữ liệu phân bổ ví cho token này.",
                              "Holder distribution unavailable for this mint."
                            )}
                      </td>
                    </tr>
                  ) : (
                    visibleHolders.map((holder) => (
                      <tr
                        key={`${holder.rank}_${holder.address}`}
                        className="transition-colors hover:bg-white/[0.025]"
                      >
                        <td className="px-2.5 py-1 text-zinc-500">{holder.rank}</td>
                        <td className="px-2 py-1">
                          <div className="inline-flex items-center gap-1.5">
                            <a
                              href={`https://solscan.io/account/${holder.address}`}
                              target="_blank"
                              rel="noreferrer"
                              className="nodrag nopan inline-flex items-center gap-1 text-zinc-200 hover:text-sky-300"
                            >
                              {shortenAddress(holder.address)}
                              <ExternalLink className="h-2.5 w-2.5 text-zinc-500" />
                            </a>
                            {holder.label && (
                              <span className="rounded border border-sky-400/20 bg-sky-500/10 px-1.5 font-sans text-[9.5px] text-sky-300">
                                {holder.label}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-2 py-1 text-right text-zinc-200">
                          {formatCompactAmount(holder.amount)}
                        </td>
                        <td className="px-2.5 py-1 text-right">
                          <div className="inline-flex items-center justify-end gap-2">
                            <div className="h-1.5 w-16 overflow-hidden rounded-full bg-white/[0.06]">
                              <div
                                className="h-full rounded-full bg-sky-400/80"
                                style={{
                                  width: `${Math.min(100, Math.max(2, holder.percentage))}%`,
                                }}
                              />
                            </div>
                            <span className="w-12 text-right text-zinc-100">
                              {holder.percentage.toFixed(2)}%
                            </span>
                          </div>
                        </td>
                        <td className="px-2.5 py-1 text-right text-zinc-300">
                          {holder.valueUsd !== null
                            ? formatUsdCompact(holder.valueUsd)
                            : "—"}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 3: POOLS & MARKETS (6 rows/page + Pagination) */}
        {activeTab === "pools" && (
          <div className="flex h-full flex-col overflow-hidden">
            <div className="flex h-7 shrink-0 items-center justify-between gap-2 border-b border-white/[0.05] bg-[#0b0d13] px-2.5 text-[10.5px]">
              <span className="text-zinc-400">
                {t(
                  `Các pool thanh khoản Solana DEX cho ${baseSymbol}`,
                  `Solana DEX liquidity pools for ${baseSymbol}`
                )}{" "}
                <span className="font-mono text-zinc-500">({relatedPools.length})</span>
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

            <div className="min-h-0 flex-1 overflow-hidden">
              <table className="w-full border-collapse text-left font-mono text-[11px] tabular-nums">
                <thead className="bg-[#0d1017] font-sans text-[10px] uppercase tracking-wider text-zinc-500">
                  <tr className="border-b border-white/[0.06]">
                    <th className="px-2.5 py-1 font-medium">{t("Cặp giao dịch", "Pair")}</th>
                    <th className="px-2 py-1 font-medium">{t("Sàn DEX", "DEX")}</th>
                    <th className="px-2 py-1 text-right font-medium">{t("Phí", "Fee")}</th>
                    <th className="px-2 py-1 text-right font-medium">{t("Giá USD", "Price")}</th>
                    <th className="px-2 py-1 text-right font-medium">24h %</th>
                    <th className="px-2 py-1 text-right font-medium">{t("KL 24h", "24h Vol")}</th>
                    <th className="px-2 py-1 text-right font-medium">{t("Thanh khoản", "Liquidity")}</th>
                    <th className="px-2 py-1 text-right font-medium">{t("GD 24h", "24h Txns")}</th>
                    <th className="px-2.5 py-1 text-right font-medium">{t("Thao tác", "Action")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.04]">
                  {visiblePools.length === 0 ? (
                    <tr>
                      <td
                        colSpan={9}
                        className="px-4 py-8 text-center font-sans text-xs text-zinc-500"
                      >
                        {poolDataLoading
                          ? t(
                              `Đang tải các pool Solana DEX cho ${baseSymbol}...`,
                              `Loading Solana DEX pools for ${baseSymbol}...`
                            )
                          : t(
                              `Không tìm thấy pool DEX khác cho ${baseSymbol}.`,
                              `No additional DEX pools found for ${baseSymbol}.`
                            )}
                      </td>
                    </tr>
                  ) : (
                    visiblePools.map((p) => {
                      const isActive = p.address === poolAddress;
                      return (
                        <tr
                          key={p.address}
                          className={`transition-colors ${
                            isActive ? "bg-sky-500/[0.05]" : "hover:bg-white/[0.025]"
                          }`}
                        >
                          <td className="whitespace-nowrap px-2.5 py-1 font-sans font-medium text-zinc-100">
                            {p.name}
                          </td>
                          <td className="whitespace-nowrap px-2 py-1 font-sans text-zinc-400">
                            {p.dexName}
                          </td>
                          <td className="whitespace-nowrap px-2 py-1 text-right text-zinc-400">
                            {(p.feeTierBps / 100).toFixed(2)}%
                          </td>
                          <td className="whitespace-nowrap px-2 py-1 text-right text-zinc-200">
                            {formatTokenPrice(p.priceUsd)}
                          </td>
                          <td
                            className={`whitespace-nowrap px-2 py-1 text-right ${
                              p.priceChange24hPct >= 0
                                ? "text-emerald-400"
                                : "text-rose-400"
                            }`}
                          >
                            {formatSignedPct(p.priceChange24hPct)}
                          </td>
                          <td className="whitespace-nowrap px-2 py-1 text-right text-zinc-200">
                            {formatUsdCompact(p.volume24hUsd)}
                          </td>
                          <td className="whitespace-nowrap px-2 py-1 text-right text-zinc-200">
                            {formatUsdCompact(p.reserveUsd)}
                          </td>
                          <td className="whitespace-nowrap px-2 py-1 text-right text-zinc-400">
                            {p.txns24h.toLocaleString("en-US")}
                          </td>
                          <td className="whitespace-nowrap px-2.5 py-1 text-right font-sans">
                            {isActive ? (
                              <span className="inline-flex items-center rounded border border-sky-400/30 bg-sky-500/12 px-1.5 py-0 text-[9.5px] font-medium leading-4 text-sky-300">
                                {t("Đang mở", "Active")}
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => onSelectPoolAddress(p.address)}
                                className="nodrag nopan rounded border border-white/[0.1] bg-white/[0.04] px-1.5 py-0 text-[9.5px] font-medium leading-4 text-zinc-200 transition-colors hover:border-sky-400/40 hover:bg-sky-500/12 hover:text-sky-200"
                              >
                                {t("Mở biểu đồ", "Open Chart")}
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 4: ABOUT & TOKENOMICS (Compact 2-column grid, 4-line clamp, ZERO scroll) */}
        {activeTab === "about" && (
          <div className="h-full overflow-hidden p-2.5">
            <div className="grid h-full grid-cols-[1.2fr_1fr] gap-2.5 overflow-hidden">
              {/* Left Column: Identity, Categories, Clamped Description & Official Links */}
              <div className="flex flex-col justify-between overflow-hidden rounded-lg border border-white/[0.07] bg-[#0d1017] p-2.5">
                <div className="space-y-2 overflow-hidden">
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
                          className="h-6 w-6 shrink-0 rounded-full border border-white/[0.08] bg-[#141722] object-cover"
                        />
                      ) : (
                        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-white/[0.08] bg-[#141722] text-[10px] font-semibold text-sky-300">
                          {baseSymbol.slice(0, 2).toUpperCase()}
                        </span>
                      )}
                      <div className="flex min-w-0 items-center gap-1.5">
                        <h3 className="truncate text-xs font-semibold text-zinc-100">
                          {coinOverview?.name ||
                            poolDetail?.baseToken.name ||
                            baseSymbol}
                        </h3>
                        <span className="font-mono text-[11px] text-zinc-400">
                          {baseSymbol}
                        </span>
                        {coinOverview?.marketCapRank && (
                          <span className="shrink-0 rounded border border-white/[0.08] bg-white/[0.04] px-1.5 py-0 font-mono text-[9.5px] text-zinc-300">
                            #{coinOverview.marketCapRank}
                          </span>
                        )}
                      </div>
                    </div>

                    {coinOverview?.gtScore !== null &&
                      coinOverview?.gtScore !== undefined && (
                        <span className="inline-flex shrink-0 items-center gap-1 text-[10px] text-emerald-400">
                          <ShieldCheck className="h-3 w-3" />
                          GT {coinOverview.gtScore.toFixed(0)}/100
                        </span>
                      )}
                  </div>

                  {coinOverview && coinOverview.categories.length > 0 && (
                    <div className="flex flex-wrap gap-1 overflow-hidden">
                      {coinOverview.categories.slice(0, 4).map((cat) => (
                        <span
                          key={cat}
                          className="rounded border border-white/[0.06] bg-white/[0.03] px-1.5 py-0 text-[9.5px] leading-4 text-zinc-300"
                        >
                          {cat}
                        </span>
                      ))}
                    </div>
                  )}

                  {/* Description clamped strictly to 4 lines -> zero vertical scroll */}
                  <p className="line-clamp-4 text-[11px] leading-[1.4] text-zinc-400">
                    {cleanDescription ||
                      t(
                        "Token Solana on-chain được theo dõi trực tiếp qua CoinGecko Analyst Pro và nguồn DEX GeckoTerminal.",
                        "On-chain Solana token tracked live via CoinGecko Analyst Pro and GeckoTerminal DEX feeds."
                      )}
                  </p>
                </div>

                {/* Official Links */}
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  {coinOverview?.links.homepage && (
                    <a
                      href={coinOverview.links.homepage}
                      target="_blank"
                      rel="noreferrer"
                      className="nodrag nopan inline-flex items-center gap-1 rounded border border-white/[0.08] bg-[#121520] px-1.5 py-0.5 text-[10px] text-zinc-300 hover:border-sky-400/40 hover:text-sky-200"
                    >
                      <Globe className="h-2.5 w-2.5" />
                      {t("Trang web", "Website")}
                    </a>
                  )}
                  {coinOverview?.links.twitter && (
                    <a
                      href={coinOverview.links.twitter}
                      target="_blank"
                      rel="noreferrer"
                      className="nodrag nopan inline-flex items-center gap-1 rounded border border-white/[0.08] bg-[#121520] px-1.5 py-0.5 text-[10px] text-zinc-300 hover:border-sky-400/40 hover:text-sky-200"
                    >
                      <ExternalLink className="h-2.5 w-2.5" />
                      X
                    </a>
                  )}
                  {coinOverview?.links.telegram && (
                    <a
                      href={coinOverview.links.telegram}
                      target="_blank"
                      rel="noreferrer"
                      className="nodrag nopan inline-flex items-center gap-1 rounded border border-white/[0.08] bg-[#121520] px-1.5 py-0.5 text-[10px] text-zinc-300 hover:border-sky-400/40 hover:text-sky-200"
                    >
                      <Send className="h-2.5 w-2.5" />
                      Telegram
                    </a>
                  )}
                  {coinOverview?.links.discord && (
                    <a
                      href={coinOverview.links.discord}
                      target="_blank"
                      rel="noreferrer"
                      className="nodrag nopan inline-flex items-center gap-1 rounded border border-white/[0.08] bg-[#121520] px-1.5 py-0.5 text-[10px] text-zinc-300 hover:border-sky-400/40 hover:text-sky-200"
                    >
                      <ExternalLink className="h-2.5 w-2.5" />
                      Discord
                    </a>
                  )}
                  <a
                    href={
                      poolDetail?.solscanTokenUrl ||
                      `https://solscan.io/token/${baseMint}`
                    }
                    target="_blank"
                    rel="noreferrer"
                    className="nodrag nopan inline-flex items-center gap-1 rounded border border-white/[0.08] bg-[#121520] px-1.5 py-0.5 text-[10px] text-zinc-300 hover:border-sky-400/40 hover:text-sky-200"
                  >
                    <ExternalLink className="h-2.5 w-2.5" />
                    Solscan
                  </a>
                </div>
              </div>

              {/* Right Column: 24h Range + Supply Breakdown + ATH/ATL */}
              <div className="flex flex-col justify-between gap-2 overflow-hidden">
                {/* 24h Low - High Range Bar */}
                <div className="rounded-lg border border-white/[0.07] bg-[#0d1017] px-2.5 py-1.5">
                  <div className="flex items-center justify-between text-[9.5px] uppercase tracking-wider text-zinc-500">
                    <span>{t("Biên độ giá 24h", "24h Price Range")}</span>
                    <span className="font-mono text-zinc-300">
                      {t("Hiện tại", "Spot")} {formatTokenPrice(currentPrice)}
                    </span>
                  </div>
                  <div className="mt-1.5 flex items-center gap-2 font-mono text-[10.5px] tabular-nums">
                    <span className="text-zinc-400">
                      {low24h !== null ? formatTokenPrice(low24h) : "—"}
                    </span>
                    <div className="relative h-1.5 flex-1 rounded-full bg-white/[0.08]">
                      <div
                        className="absolute inset-y-0 left-0 rounded-full bg-gradient-to-r from-rose-400/70 via-sky-400/70 to-emerald-400/70"
                        style={{ width: `${rangePosPct}%` }}
                      />
                      <span
                        className="absolute top-1/2 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white bg-sky-400 shadow"
                        style={{ left: `${rangePosPct}%` }}
                      />
                    </div>
                    <span className="text-zinc-400">
                      {high24h !== null ? formatTokenPrice(high24h) : "—"}
                    </span>
                  </div>
                </div>

                {/* Supply Breakdown */}
                <div className="rounded-lg border border-white/[0.07] bg-[#0d1017] px-2.5 py-1.5">
                  <div className="flex items-center justify-between text-[9.5px] uppercase tracking-wider text-zinc-500">
                    <span>{t("Cơ cấu nguồn cung", "Supply Breakdown")}</span>
                    {circulatingPct !== null && (
                      <span className="font-mono text-sky-300 tabular-nums">
                        {circulatingPct.toFixed(1)}%
                      </span>
                    )}
                  </div>
                  <div className="mt-1 grid grid-cols-3 gap-1.5 font-mono text-[10.5px] tabular-nums">
                    <div>
                      <div className="font-sans text-[9.5px] text-zinc-500">
                        {t("Lưu hành", "Circulating")}
                      </div>
                      <div className="text-zinc-100">
                        {formatCompactAmount(coinOverview?.circulatingSupply)}
                      </div>
                    </div>
                    <div>
                      <div className="font-sans text-[9.5px] text-zinc-500">
                        {t("Tổng cung", "Total")}
                      </div>
                      <div className="text-zinc-100">
                        {formatCompactAmount(coinOverview?.totalSupply)}
                      </div>
                    </div>
                    <div>
                      <div className="font-sans text-[9.5px] text-zinc-500">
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

                {/* ATH / ATL Milestones */}
                <div className="grid grid-cols-2 gap-2">
                  <div className="rounded-lg border border-white/[0.07] bg-[#0d1017] px-2.5 py-1.5 font-mono tabular-nums">
                    <div className="flex items-center justify-between font-sans text-[9.5px] uppercase tracking-wider text-zinc-500">
                      <span>{t("Đỉnh (ATH)", "ATH")}</span>
                      <span className="font-mono text-[9px] text-zinc-600">
                        {formatShortDate(coinOverview?.athDate)}
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-baseline justify-between gap-1">
                      <span className="text-[11px] font-semibold text-zinc-100">
                        {coinOverview?.athUsd !== null &&
                        coinOverview?.athUsd !== undefined
                          ? formatTokenPrice(coinOverview.athUsd)
                          : "—"}
                      </span>
                      {coinOverview?.athChangePct !== null &&
                        coinOverview?.athChangePct !== undefined && (
                          <span
                            className={`text-[10px] ${
                              coinOverview.athChangePct >= 0
                                ? "text-emerald-400"
                                : "text-rose-400"
                            }`}
                          >
                            {formatSignedPct(coinOverview.athChangePct)}
                          </span>
                        )}
                    </div>
                  </div>

                  <div className="rounded-lg border border-white/[0.07] bg-[#0d1017] px-2.5 py-1.5 font-mono tabular-nums">
                    <div className="flex items-center justify-between font-sans text-[9.5px] uppercase tracking-wider text-zinc-500">
                      <span>{t("Đáy (ATL)", "ATL")}</span>
                      <span className="font-mono text-[9px] text-zinc-600">
                        {formatShortDate(coinOverview?.atlDate)}
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-baseline justify-between gap-1">
                      <span className="text-[11px] font-semibold text-zinc-100">
                        {coinOverview?.atlUsd !== null &&
                        coinOverview?.atlUsd !== undefined
                          ? formatTokenPrice(coinOverview.atlUsd)
                          : "—"}
                      </span>
                      {coinOverview?.atlChangePct !== null &&
                        coinOverview?.atlChangePct !== undefined && (
                          <span className="text-[10px] text-emerald-400">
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

        {/* TAB 5: SOLANA SCREENER (6 rows/page + Pagination) */}
        {activeTab === "screener" && (
          <div className="flex h-full flex-col overflow-hidden">
            <div className="flex h-7 shrink-0 items-center justify-between gap-2 border-b border-white/[0.05] bg-[#0b0d13] px-2.5">
              <div className="flex items-center gap-1">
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
                    className={`nodrag nopan rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                      marketCategory === cat.key
                        ? "bg-sky-500/15 text-sky-300"
                        : "text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-200"
                    }`}
                  >
                    {cat.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2">
                <div className="relative flex items-center">
                  <Search className="pointer-events-none absolute left-2 h-2.5 w-2.5 text-zinc-500" />
                  <input
                    type="text"
                    value={marketSearch}
                    onChange={(e) => setMarketSearch(e.target.value)}
                    placeholder={t("Tìm đồng coin hoặc mã...", "Search coin or ticker...")}
                    className="nodrag nopan h-5 w-36 rounded border border-white/[0.08] bg-[#090a0f] pl-5 pr-5 text-[10px] text-zinc-200 placeholder:text-zinc-600 focus:border-sky-400/50 focus:outline-none"
                  />
                  {marketSearch && (
                    <button
                      type="button"
                      onClick={() => setMarketSearch("")}
                      className="nodrag nopan absolute right-1 text-zinc-500 hover:text-zinc-200"
                    >
                      <X className="h-2.5 w-2.5" />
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

            <div className="min-h-0 flex-1 overflow-hidden">
              <table className="w-full border-collapse text-left font-mono text-[11px] tabular-nums">
                <thead className="bg-[#0d1017] font-sans text-[10px] uppercase tracking-wider text-zinc-500">
                  <tr className="border-b border-white/[0.06]">
                    <th className="px-2.5 py-1 font-medium">{t("Hạng", "#")}</th>
                    <th className="px-2 py-1 font-medium">{t("Đồng coin", "Coin")}</th>
                    <th className="px-2 py-1 text-right font-medium">{t("Giá USD", "Price")}</th>
                    <th className="px-2 py-1 text-right font-medium">1h %</th>
                    <th className="px-2 py-1 text-right font-medium">24h %</th>
                    <th className="px-2 py-1 text-right font-medium">{t("7n %", "7d %")}</th>
                    <th className="px-2 py-1 text-right font-medium">{t("KL 24h", "24h Vol")}</th>
                    <th className="px-2 py-1 text-right font-medium">{t("Vốn hóa", "MCap")}</th>
                    <th className="px-2.5 py-1 text-right font-medium">{t("Biểu đồ 7n", "7d Trend")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.04]">
                  {visibleMarkets.length === 0 ? (
                    <tr>
                      <td
                        colSpan={9}
                        className="px-4 py-8 text-center font-sans text-xs text-zinc-500"
                      >
                        {marketsLoading
                          ? t(
                              "Đang tải bộ lọc thị trường CoinGecko Pro...",
                              "Loading CoinGecko Pro Solana Market Screener..."
                            )
                          : t("Không tìm thấy đồng coin phù hợp.", "No matching coins found.")}
                      </td>
                    </tr>
                  ) : (
                    visibleMarkets.map((coin, idx) => (
                      <tr
                        key={coin.id}
                        onClick={() => onSelectMarketCoin(coin.symbol)}
                        className="nodrag nopan cursor-pointer transition-colors hover:bg-sky-500/[0.06]"
                      >
                        <td className="px-2.5 py-1 text-zinc-500">
                          {coin.marketCapRank ?? (screenerPage - 1) * PAGE_SIZE + idx + 1}
                        </td>
                        <td className="px-2 py-1 font-sans">
                          <div className="flex items-center gap-1.5">
                            {coin.image ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img
                                src={coin.image}
                                alt={coin.symbol}
                                loading="lazy"
                                referrerPolicy="no-referrer"
                                className="h-4 w-4 shrink-0 rounded-full border border-white/[0.08] bg-[#141722] object-cover"
                              />
                            ) : (
                              <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[#141722] text-[8.5px] font-semibold text-sky-300">
                                {coin.symbol.slice(0, 2).toUpperCase()}
                              </span>
                            )}
                            <span className="font-semibold text-zinc-100">
                              {coin.symbol.toUpperCase()}
                            </span>
                            <span className="max-w-[110px] truncate text-[10px] text-zinc-500">
                              {coin.name}
                            </span>
                          </div>
                        </td>
                        <td className="px-2 py-1 text-right text-zinc-100">
                          {formatTokenPrice(coin.currentPrice)}
                        </td>
                        <td
                          className={`px-2 py-1 text-right ${
                            coin.priceChange1hPct >= 0
                              ? "text-emerald-400"
                              : "text-rose-400"
                          }`}
                        >
                          {formatSignedPct(coin.priceChange1hPct)}
                        </td>
                        <td
                          className={`px-2 py-1 text-right ${
                            coin.priceChange24hPct >= 0
                              ? "text-emerald-400"
                              : "text-rose-400"
                          }`}
                        >
                          {formatSignedPct(coin.priceChange24hPct)}
                        </td>
                        <td
                          className={`px-2 py-1 text-right ${
                            coin.priceChange7dPct >= 0
                              ? "text-emerald-400"
                              : "text-rose-400"
                          }`}
                        >
                          {formatSignedPct(coin.priceChange7dPct)}
                        </td>
                        <td className="px-2 py-1 text-right text-zinc-300">
                          {formatUsdCompact(coin.totalVolume)}
                        </td>
                        <td className="px-2 py-1 text-right text-zinc-200">
                          {formatUsdCompact(coin.marketCap)}
                        </td>
                        <td className="px-2.5 py-1 text-right">
                          <div className="inline-flex justify-end">
                            <SparklineSvg
                              points={coin.sparkline7d}
                              positive={coin.priceChange7dPct >= 0}
                            />
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default TerminalBottomTabs;
