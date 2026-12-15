"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, ChartNoAxesColumn, ExternalLink, RefreshCw, X } from "lucide-react";
import { CoinGeckoIcon } from "@/components/ui/CoinGeckoIcon";
import { CoinIcon } from "@/components/ui/CoinIcon";
import { formatUsdCompact } from "@/lib/format";
import { useLanguage } from "@/lib/i18n";
import {
  COMPARISON_LIFETIME_MS, compareCosts, comparisonIsCurrent, comparisonSizes, costLimitBps, poolTurnover,
} from "@/lib/order-size-comparison";
import type { SizeChoice } from "@/lib/market-risk/exit-review";
import { formatQuoteAtoms } from "@/lib/quote-display";
import { compareOrderSizes, type ComparisonRequest } from "@/lib/round-trip-quotes";
import { useMarketEvidence, type Evidence } from "./useMarketEvidence";
import { MarketEvidence } from "./MarketEvidence";
import type { SolanaMintOnChainIntel } from "@/lib/solana-onchain";
import { ExitIntelligence } from "./ExitIntelligence";
import { OrderSizeRows } from "./OrderSizeRows";

export interface SizeMarket {
  rpc?: SolanaMintOnChainIntel | null;
  poolAddress: string;
  poolQuoteMint: string;
  poolSymbol?: string;
  image?: string | null;
  dex?: string;
  request: ComparisonRequest;
}

export interface SizeProps {
  market: SizeMarket;
  baseSymbol: string;
  quoteSymbol: "USDC" | "SOL";
  busy: boolean;
  onChoose: (amount: string, choice: SizeChoice) => void;
}

export function OrderSizeComparison(props: SizeProps) {
  const [limit, setLimit] = useState("0.75");
  return <SizeDisclosure {...props} key={JSON.stringify([props.market.poolAddress, props.market.request])}
    limit={limit} setLimit={setLimit} />;
}

type Controls = SizeProps & { limit: string; setLimit: (value: string) => void };

function SizeDisclosure(props: Controls) {
  const { t } = useLanguage();
  const [expanded, setExpanded] = useState(false);
  const { intent, minimumRaw, quoteDecimals } = props.market.request;
  const sizes = comparisonSizes(intent.amountRaw, minimumRaw);
  if (sizes.length < 2) return null;
  return (
    <div className="nodrag nopan pt-1">
      <button type="button" data-testid="compare-sizes" aria-expanded={expanded} aria-haspopup="dialog"
        className="flex min-h-9 w-full items-center gap-1.5 rounded border border-accent/25 bg-accent/10 px-2 text-left font-medium text-accent transition-colors hover:bg-accent/20"
        onClick={() => setExpanded(true)}>
        <ChartNoAxesColumn aria-hidden className="size-4 shrink-0" />
        <span className="shrink-0">{t("Phân tích thoát", "Exit intelligence")}</span>
        <span className="ml-auto truncate font-mono text-[10px] text-blue-100/80">
          {sizes.map(raw => formatQuoteAtoms(raw, quoteDecimals)).join(" · ")}
        </span>
        <ArrowUpRight aria-hidden className="size-3.5 shrink-0" />
      </button>
      {expanded && createPortal(<SizeResults {...props} dismiss={() => setExpanded(false)} />, document.body)}
    </div>
  );
}

const REFRESH_INTERVAL_MS = 10_000;

function useSizeSnapshot({ request, poolAddress }: SizeMarket) {
  const { data, dataUpdatedAt, isFetching, isError, refetch } = useQuery({
    queryKey: ["order-size-comparison", poolAddress, request],
    queryFn: ({ signal }) => compareOrderSizes(request, signal),
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 60_000,
    staleTime: query => Math.max(REFRESH_INTERVAL_MS,
      (query.state.data?.rateLimitedUntil ?? 0) - query.state.dataUpdatedAt),
  });
  const [clock, setClock] = useState(() => ({ now: Date.now(), dataUpdatedAt }));
  const now = clock.dataUpdatedAt === dataUpdatedAt ? clock.now : dataUpdatedAt;
  useEffect(() => {
    const tick = () => setClock({ now: Date.now(), dataUpdatedAt });
    const timer = setInterval(tick, 1000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [dataUpdatedAt]);
  const retryAt = data ? Math.max(data.startedAt + REFRESH_INTERVAL_MS, data.rateLimitedUntil) : 0;
  const current = data && !isFetching && !isError && comparisonIsCurrent(data.startedAt, now) ? data : null;
  return {
    current, now, isFetching, refetch, canRefresh: !isFetching && now >= retryAt,
    expired: !!data && !isError && !isFetching && !current,
    secondsLeft: current ? Math.ceil((current.startedAt + COMPARISON_LIFETIME_MS - now) / 1000) : 0,
    wait: data ? Math.max(0, Math.ceil((data.rateLimitedUntil - now) / 1000)) : 0,
  };
}

function PoolContext({ pool }: Pick<Evidence, "pool">) {
  const { t } = useLanguage();
  const ratio = pool && poolTurnover(pool.volume24h ?? null, pool.reserve);
  return (
    <div className="grid grid-cols-3 gap-2 rounded-md bg-surface-2 px-3 py-2 text-xs text-zinc-400 sm:grid-cols-4 sm:gap-4 sm:px-5 sm:py-3">
      {[
        [t("Thanh khoản", "Pool liquidity"), pool?.reserve != null ? formatUsdCompact(pool.reserve) : "—"],
        [t("KL 24h", "24h volume"), pool?.volume24h != null ? formatUsdCompact(pool.volume24h) : "—"],
        [t("KL/TK", "Vol / liquidity"), ratio ? ratio.toLocaleString("en-US", { maximumSignificantDigits: 3 }) + "×" : "—"],
      ].map(([title, value]) => (
        <div key={title}>
          {title}
          <p className="pt-0.5 font-mono text-[14px] font-semibold text-zinc-100 sm:text-lg">{value}</p>
        </div>
      ))}
      <div className="col-span-3 flex flex-wrap items-center justify-between gap-1 text-[11px] sm:col-span-1 sm:flex-col sm:items-end sm:justify-center sm:text-xs">
        <a href={pool?.source === "geckoterminal-public" ? "https://www.geckoterminal.com/solana/pools/" + pool.address : "https://www.coingecko.com/en/api"} target="_blank" rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 hover:text-zinc-100">
          {pool?.source === "geckoterminal-public" ? "GeckoTerminal" : <><CoinGeckoIcon size={14} /><span>Powered by CoinGecko API</span></>}
          <ExternalLink className="size-3" />
        </a>
        {pool ? new Date(pool.observedAt).toISOString().slice(11, 19) + " UTC" : t("Thiếu dữ liệu mới", "No fresh data")}
      </div>
    </div>
  );
}

function SizeResults({ limit, setLimit, dismiss, ...props }: Controls & { dismiss: () => void }) {
  const { t } = useLanguage();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const { market, baseSymbol } = props;
  const mint = market.request.intent.outputMint;
  const { current, now, secondsLeft, isFetching, canRefresh, refetch, expired, wait } = useSizeSnapshot(market);
  const limitBps = costLimitBps(limit);
  const costs = compareCosts(current?.rows ?? [], limitBps);
  const [allowEstimate, setAllowEstimate] = useState(false);
  const [cap, setCap] = useState("");
  const capBps = cap.trim() ? costLimitBps(cap) : null;
  const report = useMarketEvidence(market, current?.rows ?? [], true, allowEstimate && !!capBps);
  useLayoutEffect(() => {
    const node = ref.current;
    if (node && !node.open) node.showModal();
    return () => node?.close();
  }, []);
  return (
    <dialog ref={ref} aria-labelledby={titleId} data-testid="size-results"
      onCancel={e => { e.preventDefault(); dismiss(); }}
      onClick={e => { if (e.target === e.currentTarget) dismiss(); }}
      onKeyDown={e => e.stopPropagation()}
      className="daneon-scroll m-auto max-h-[94dvh] w-[min(950px,96vw)] max-w-none overflow-y-auto overscroll-contain rounded-xl border border-white/15 bg-surface-1 p-0 text-sm text-zinc-200 tabular-nums shadow-2xl backdrop:bg-black/65">
      <div className="space-y-3 p-3 sm:space-y-3.5 sm:p-5">
        <header className="sticky -top-3 z-10 -mx-3 flex items-center gap-3 bg-surface-1 px-3 py-1 sm:static sm:py-0">
          <CoinIcon symbol={baseSymbol} mint={mint} imageUrl={market.image} size={38} />
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="text-lg font-semibold tracking-tight text-zinc-50 sm:text-2xl">
              {t("Chi phí thoát theo cỡ lệnh", "Exit intelligence")}
            </h2>
            <div className="flex flex-wrap items-center gap-x-2 text-xs text-zinc-400 sm:text-sm">
              <a href={`https://www.geckoterminal.com/solana/pools/${market.poolAddress}`} target="_blank" rel="noopener noreferrer"
                className="max-w-full truncate font-medium text-zinc-200 hover:underline">
                {baseSymbol}{market.poolSymbol && "/" + market.poolSymbol}
              </a>
              {market.dex}
              <a href={`https://solscan.io/token/${mint}`} title={mint} target="_blank" rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-mono text-xs hover:text-accent">
                {mint.slice(0, 5)}…{mint.slice(-5)} <ArrowUpRight aria-hidden className="size-3" />
              </a>
            </div>
          </div>
          <button type="button" data-testid="close-sizes" onClick={dismiss} aria-label={t("Đóng", "Close")}
            className="rounded-md p-2 text-zinc-400 hover:bg-surface-3 hover:text-zinc-100"><X className="size-5" /></button>
        </header>
        <PoolContext pool={report.pool} />
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs sm:text-sm">
          <label className="flex items-center gap-2">
            {t("Ngưỡng chi phí", "Cost limit")}
            <span className="flex items-center gap-1 rounded-md border border-white/20 bg-surface-0 pr-2 text-zinc-400 focus-within:border-accent">
              <input type="text" inputMode="decimal" value={limit} aria-invalid={limitBps === null}
                data-testid="size-cost-limit" autoComplete="off" maxLength={6}
                onChange={e => setLimit(e.target.value)}
                className="w-[3.8rem] bg-transparent py-1.5 text-right font-mono text-base text-zinc-100 outline-none aria-invalid:text-amber-300" />%
            </span>
          </label>
          <div role="status" className="order-last w-full sm:order-none sm:w-auto">
            {limitBps === null ?
              <span className="text-amber-300">{t("Nhập 0–100%, tối đa 2 số lẻ.", "Use 0–100% with up to two decimals.")}</span>
              : current && <>
                <span>{t(`${costs.within}/${current.rows.length} trong giới hạn chi phí`, `${costs.within} of ${current.rows.length} within cost limit`)}</span>
                <span className="text-zinc-400"> · {t("trước phí mạng", "before network fees")}</span>
                {costs.priced < current.rows.length && <span className="text-amber-300">
                  {" · "}{current.rows.length - costs.priced} {t("chưa có giá", "unpriced")}
                </span>}
              </>}
          </div>
          <button type="button" disabled={!canRefresh} onClick={() => void refetch()}
            aria-label={t("Cập nhật giá", "Refresh quotes")} data-testid="refresh-sizes"
            className="ml-auto flex min-h-9 items-center gap-2 rounded-md px-2 text-accent hover:bg-surface-2 disabled:text-zinc-400">
            {wait > 0 ? `${wait}s` : current ? t(`Còn ${secondsLeft}s`, `${secondsLeft}s left`) : t("Cập nhật", "Refresh")}
            <RefreshCw aria-hidden className={`size-4 ${isFetching ? "animate-spin" : ""}`} />
          </button>
        </div>
        <ExitIntelligence allowEstimate={allowEstimate} setAllowEstimate={setAllowEstimate}
          cap={cap} capBps={capBps} setCap={setCap} market={market} quoteSymbol={props.quoteSymbol} snapshot={current} report={report} now={now} limit={limitBps} />
        <MarketEvidence market={market} report={report} />
        {wait > 0 && <p className="text-amber-300">{t("Đã chạm giới hạn báo giá.", "Quote rate limit reached.")}</p>}
        {current ? <>
          {current.timedOut && <p className="text-amber-300">{t("Một số báo giá quá hạn chờ.", "Some quotes timed out.")}</p>}
          <OrderSizeRows {...props} capBps={capBps} report={report} rows={current.rows} costs={costs} startedAt={current.startedAt} limitBps={limitBps} />
        </> : <div role="status" className="grid min-h-44 place-content-center rounded-lg border border-border p-4 text-center text-zinc-300">
          {isFetching ? t("Đang lấy từng cặp giá mua và bán…", "Quoting each buy and resale…")
            : expired ? t("Báo giá đã hết hạn. Hãy cập nhật.", "Quotes expired. Refresh to compare.")
            : t("Chưa lấy được báo giá.", "Quotes unavailable.")}
        </div>}
        <footer className="space-y-1 text-[11px] leading-relaxed text-zinc-400 sm:text-xs">
          <p><span className="text-zinc-200">Jupiter {current && new Date(current.startedAt).toISOString().slice(11, 19) + " UTC"}</span>
            {" · "}{t("Báo giá mua rồi bán toàn bộ lượng nhận dự kiến. Tuyến có thể qua pool khác.",
              "Each sale uses the full quoted buy output. Routes can use other pools. Network fees excluded.")}</p>
          <p>{t("Ngưỡng chỉ để so sánh. Điền số tiền để đối chiếu với báo giá trên phiếu, không gửi lệnh.",
            "Limits are advisory. Choosing a size checks the ticket quote without placing an order.")}</p>
        </footer>
      </div>
    </dialog>
  );
}
