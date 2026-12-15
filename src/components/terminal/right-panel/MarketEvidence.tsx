"use client";

import { useState } from "react";
import { Activity, ChevronDown, TriangleAlert } from "lucide-react";
import { formatUsdCompact as usd } from "@/lib/format";
import { useLanguage } from "@/lib/i18n";
import { fresh } from "@/lib/market-risk/policy";
import { supportsEvents, type PoolEvidence } from "@/lib/market-risk/liquidity-flow";
import type { MarketSignal } from "@/lib/market-risk/evaluate";
import type { SizeMarket } from "./OrderSizeComparison";
import type { Evidence } from "./useMarketEvidence";
import { MarketHistory } from "./MarketHistory";

type Translate = (vi: string, en: string) => string;
const pct = (n?: number | null) => n == null ? "—" : n.toLocaleString("en-US", { maximumFractionDigits: 2 }) + "%";
const money = (n?: number | null) => n == null ? "—" : usd(n);
const stamp = (at: number) => new Date(at).toISOString().slice(11, 19) + " UTC";
const provider = (source?: string) => source === "coingecko-pro" ? "CoinGecko Pro"
  : source === "geckoterminal-public" ? "GeckoTerminal"
  : source === "solana-rpc+coingecko" ? "RPC + CoinGecko" : null;
const number = (value: number) => value.toLocaleString("en-US", { maximumFractionDigits: 1 });
const short = (key: string) => key ? key.slice(0, 5) + "…" + key.slice(-5) : "—";

function message(s: MarketSignal, t: Translate) {
  const value = pct(s.value);
  switch (s.kind) {
    case "top10": return t("Top 10 nắm " + value, "Top 10 hold " + value);
    case "outflow": return t("Rút LP ròng / TVL ", "Net LP outflow / TVL ") + s.hours + "h · " + value;
    case "flagged": return t(s.value + "/" + s.count + " giao dịch bị gắn cờ", s.value + " of " + s.count + " swaps flagged");
    case "maker": return t("Một địa chỉ chiếm " + value + " KL mẫu", "One address · " + value + " of sample volume");
    case "sells": return t("Lệnh bán chiếm " + value + " trong 1h", value + " sells in 1h by count");
    case "fading": return t("KL 1h ", "1h volume ") + value;
  }
}

type Props = { market: SizeMarket; report: Evidence; compact?: boolean };

export function MarketEvidence({ market, report, compact }: Props) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  const size = report.sizes.find(s => s.exitSignal || s.entrySignal);
  // One ticket has one exit. A chart-pool warning may refer to a completely different venue.
  const exit = compact ? size?.exitSignal : null;
  const lead = exit ?? report.common[0] ?? size?.lead;
  const routed = lead && size && (lead === size.exitSignal || lead === size.entrySignal)
    ? (lead === size.exitSignal ? size.exit : size.entry).find(h => h.pool?.address === lead.pool)
    : null;
  const origin = lead?.kind === "flagged" ? lead.source : lead?.kind === "top10" ? report.holders?.source
    : lead?.kind === "maker" ? report.tape?.source : (routed?.pool ?? report.pool)?.source;
  const partial = report.incomplete || report.sizes.some(s => s.partial);
  const Icon = lead ? TriangleAlert : Activity;
  const chartPoolScope = market.dex
    ? `${t("Pool đang xem", "Chart pool")} · ${market.dex}`
    : t("Pool đang xem", "Chart pool");
  const scope = exit ? t("Tuyến bán", "Exit route") : lead?.kind === "top10" ? t("Token", "Token") : report.common.length
    ? chartPoolScope : size?.exitSignal ? t("Tuyến bán", "Exit route") : t("Tuyến mua", "Buy route");
  const headline = lead ? message(lead, t) : null;
  const title = lead ? scope + " · " + headline
    : report.loading ? t("Đang kiểm tra thị trường…", "Checking markets…")
    : !report.pool ? t("Thiếu dữ liệu thị trường", "Market data unavailable")
    : partial ? t("Chỉ xác minh được một phần", "Partial market data")
    : t("Chưa có cảnh báo từ dữ liệu đã kiểm tra", "No alerts in observed data");

  const compactMeta = [
    provider(origin),
    partial && !report.loading && t("Một phần", "Partial"),
    exit && t("Xem tuyến bán", "Review exit"),
  ].filter(Boolean).join(" · ");

  return (
    <section data-testid="market-evidence" className={`rounded-md border text-xs leading-relaxed ${lead
      ? "border-amber-300/25 bg-amber-400/[0.055]" : "border-border/70 bg-white/[0.015]"}`}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(v => !v)} data-testid="market-toggle"
        className={`flex w-full items-center gap-1.5 text-left ${compact ? (lead ? "p-2" : "px-2 py-1.5") : "px-3 py-2.5 sm:px-4"}`}>
        <Icon className={`${compact && !lead ? "size-3.5" : "size-4"} shrink-0 ${lead ? "text-amber-300" : "text-zinc-500"}`} aria-hidden />
        <span className="min-w-0 flex-1">
          {compact && !lead ? (
            <span className="flex items-center justify-between gap-1.5 text-[11px]">
              <span className="truncate font-medium text-zinc-400">{title}</span>
              {compactMeta && <span className="shrink-0 font-mono text-[10px] text-zinc-500">{compactMeta}</span>}
            </span>
          ) : (
            <>
              <span className={`block font-medium ${lead ? "text-amber-200" : "text-zinc-300"} ${compact ? "text-[11px]" : "sm:text-sm"}`}>{title}</span>
              {!compact && lead && <span className="text-zinc-400">
                {lead.kind === "fading" ? t("So với trung bình mỗi giờ của 5 giờ trước.", "Compared with the hourly average of the prior five hours.")
                  : lead.kind === "flagged"
                    ? <>{provider(lead.source)} · {short(lead.pool)} · {stamp(lead.first)}–{stamp(lead.last)}</>
                    : t("Cảnh báo độc lập với ngưỡng chi phí.", "Market alerts are independent of the cost limit.")}
                {partial && !report.loading && t(" Dữ liệu một phần.", " Partial coverage.")}
              </span>}
              {compact && compactMeta && <span className="block text-[11px] text-zinc-300">{compactMeta}</span>}
              {compact && exit && report.common[0]?.kind === "top10" &&
                <span className="block text-[11px] text-amber-200">{message(report.common[0], t)} · {provider(report.holders?.source)}</span>}
            </>
          )}
        </span>
        {!compact && <span className="hidden text-zinc-200 sm:inline">{open ? t("Thu gọn", "Collapse") : t("Xem dữ liệu", "View evidence")}</span>}
        <ChevronDown className={`${compact && !lead ? "size-3.5" : "size-4"} shrink-0 text-zinc-400 ${open ? "rotate-180" : ""}`} aria-hidden />
      </button>
      {open && <div className={`space-y-3 border-t border-white/10 text-zinc-400 ${compact ? "p-2" : "p-3 sm:p-4"}`}>
        <Observations report={report} compact={compact} lead={lead} chartPoolScope={chartPoolScope} />
        {compact && report.sizes[0] && <RouteEvidence size={report.sizes[0]} now={report.now} />}
        {report.pool && <MarketHistory market={market} />}
      </div>}
    </section>
  );
}

function Meter({ share, tone }: { share: number | null; tone: string }) {
  return <div className="my-1.5 h-1 overflow-hidden rounded-full bg-white/10" aria-hidden>
    {share !== null && <div className={"h-full rounded-full " + tone} style={{ width: Math.min(100, share) + "%" }} />}
  </div>;
}

function Observations({ report, compact, lead, chartPoolScope }: Pick<Props, "report" | "compact"> & { lead?: MarketSignal | null; chartPoolScope: string }) {
  const { t } = useLanguage();
  const { pool, tape, holders, now } = report;
  const a = pool?.activity;
  return <>
    <div className={`grid gap-3 ${compact ? "" : "sm:grid-cols-3"}`}>
      <div>
        <p className="font-medium text-zinc-200">{t("Khối lượng mỗi giờ", "Hourly volume")}</p>
        <p className="font-mono text-sm text-zinc-100">{money(a?.hourly)} / {money(a?.baseline)}</p>
        {a?.changePct != null && <div className="my-1.5 grid gap-1" aria-hidden>
          {[a.hourly, a.baseline].map((n, i) => <span key={i} className={`h-1 rounded-full ${i ? "bg-zinc-500" : "bg-sky-300"}`}
            style={{ width: 100 * (n ?? 0) / Math.max(a.hourly ?? 0, a.baseline ?? 0) + "%" }} />)}
        </div>}
        <p>{t("1h qua / TB 5 giờ trước", "Last hour / prior 5h avg")}</p>
        <p>{t("Mua / bán 1h", "1h buys / sells")} · {a?.buys ?? "—"} / {a?.sells ?? "—"}</p>
        {pool && <p>{provider(pool.source)} · {stamp(pool.observedAt)}</p>}
      </div>
      <div>
        <p className="font-medium text-zinc-200">{t("Mẫu giao dịch", "Recent trades")}</p>
        {tape ? <>
          <p className="font-mono text-sm text-zinc-100">{pct(tape.sellPct)} {t("KL bán", "sell volume")}</p>
          <Meter share={tape.sellPct} tone="bg-orange-300" />
          <p>{tape.count} {t("giao dịch", "swaps")} · {tape.flagged ?? "—"} {t("bị gắn cờ", "flagged")}</p>
          <p>{t("Địa chỉ lớn nhất", "Top address")} · {pct(tape.makerPct)}</p>
          <p>{t("Lệnh lớn nhất / TVL", "Largest / TVL")} · {pct(tape.largestPct)}</p>
          <p>{provider(tape.source)} · {new Date(tape.first).toISOString().slice(5, 16).replace("T", " ")}–{stamp(tape.last)}</p>
        </> : t("Không có mẫu mới", "No fresh sample")}
      </div>
      <div>
        <p className="font-medium text-zinc-200">{report.wrappedSol ? t("Top 10 tài khoản WSOL", "Top 10 WSOL accounts") : t("Tỷ trọng Top 10", "Top 10 holders")}</p>
        {holders ? <>
          <p className="font-mono text-sm text-zinc-100">{pct(holders.top10)}</p>
          <Meter share={holders.top10} tone="bg-violet-300" />
          <p>{report.wrappedSol
            ? t("Tỷ lệ trên lượng WSOL, có thể gồm kho giao thức. Không thể suy ra phân bổ SOL gốc.",
              "Share of wrapped SOL, including possible protocol vaults. Native SOL ownership is unknown.")
            : t("Tổng cung, gồm cả ví sàn và kho quỹ.", "Share of total supply, including exchanges and treasuries.")}</p>
          <p>{provider(holders.source)} · {new Date(holders.updatedAt).toISOString().slice(5, 16).replace("T", " ")} UTC</p>
        </> : t("Thiếu phân bổ mới", "No fresh distribution")}
      </div>
    </div>
    {pool && <Flow pool={pool} now={now} />}
    {report.common.filter(s => !lead || s.kind !== lead.kind || s.pool !== lead.pool).map(s =>
      <p className="text-amber-200" key={s.kind}>{s.kind === "top10" ? "Token" : chartPoolScope} · {message(s, t)}</p>)}
    <p>{compact ? t("Dấu — là thiếu dữ liệu.", "A dash means data is missing.") :
      t("Mở từng mức để xem tuyến. Số chặng đã đối chiếu / tổng số chặng mua và bán. Dấu — là thiếu dữ liệu.",
        "Expand a size to see matched hops across both routes. A dash means data is missing.")}</p>
  </>;
}

function Flow({ pool, now }: { pool: PoolEvidence; now: number }) {
  const { t } = useLanguage();
  const flow = pool.liquidity && fresh(pool.liquidity.observedAt, now) ? pool.liquidity : null;
  return <div className="rounded bg-black/20 px-2 py-1.5">
    <span className="font-medium text-zinc-200">{t("Dòng vốn LP", "LP flows")} · {pool.dex === "pumpswap" ? "PumpSwap" : pool.dex}</span>
    {!supportsEvents(pool.dex) ? t(" · DEX chưa hỗ trợ", " · Unsupported DEX") :
      !flow ? t(" · Thiếu dữ liệu", " · Unavailable") :
      <>
        <span> · CoinGecko Pro · {stamp(flow.observedAt)}</span>
        {([flow.hour, flow.day]).map((v, i) => (
          <div key={i} className="flex flex-wrap gap-x-2">
            <span>{i ? "24h" : "1h"}</span>
            {v ? <>
              <span>{t("Thêm", "Added")} {usd(v.added)}</span><span>{t("Rút", "Removed")} {usd(v.removed)}</span>
              <span className="text-zinc-100">{t("Ròng", "Net")} {usd(v.net)}</span>
              {v.largest && <a className="text-accent hover:underline" target="_blank" rel="noreferrer"
                href={"https://solscan.io/tx/" + encodeURIComponent(v.largest.tx)}>
                {t("Rút lớn nhất", "Largest removal")} {usd(v.largest.usd)} ↗</a>}
            </> : t("Chưa đủ sự kiện cho kỳ này", "Incomplete event window")}
          </div>
        ))}
      </>}
  </div>;
}

type Size = Evidence["sizes"][number];
export function RouteLabel({ size, loading }: { size: Size; loading: boolean }) {
  const { t } = useLanguage();
  const signal = size.exitSignal ?? size.entrySignal;
  const venue = (size.exitSignal ? size.exit : size.entry).find(h => h.pool?.address === signal?.pool)?.hop.dexLabel;
  return <span data-testid="route-status" className={signal ? "text-amber-200" : "text-zinc-400"}>
    {signal ? (size.exitSignal ? t("Bán", "Exit") : t("Mua", "Buy")) + (venue ? " · " + venue : "") + " · " + message(signal, t)
      : loading ? t("Kiểm tra tuyến…", "Checking routes…")
      : size.lead ? t("Có cảnh báo chung", "Market alert")
      : size.partial ? t("Dữ liệu một phần", "Partial data") : t("Đã đối chiếu", "Routes checked")}
    {size.total > 0 && !loading && <span className="ml-1.5 text-zinc-400">· {size.matched}/{size.total} {t("chặng khớp", "matched")}</span>}
  </span>;
}

export function RouteEvidence({ size, now }: { size: Size; now: number }) {
  const { t } = useLanguage();
  return <div className="space-y-2" data-testid="route-evidence">
    {[size.entry, size.exit].map((hops, i) => <div key={i}>
      <p className="font-medium text-zinc-200">{i ? t("Tuyến bán", "Sell route") : t("Tuyến mua", "Buy route")}</p>
      {hops.length === 0 && t("Chưa có tuyến", "Route unavailable")}
      {hops.map(({ hop, pool }, j) => <div className="flex flex-wrap gap-x-2" key={j}>
        <span>{hop.dexLabel} · {short(hop.ammKey)}</span>
        {hop.inAmount && hop.outAmount && <span className="break-all font-mono text-[10px]">{hop.inAmount} → {hop.outAmount} {t("đơn vị gốc", "atoms")}</span>}
        {pool?.estimate ? <div className="w-full break-words font-mono text-[11px]">
          <a href={"https://explorer.solana.com/address/" + pool.address} target="_blank" rel="noreferrer"
            className="text-accent hover:underline">Solana RPC ↗ · Slot {pool.estimate.slot}</a>
          <span> · {stamp(pool.estimate.rpcAt)}</span>
          <p>CoinGecko Pro · {t("Dự trữ ước tính", "Est. reserves")} ≈ {money(pool.reserve)}</p>
          <p>{pool.estimate.sol} WSOL × ${pool.estimate.solUsd} · {stamp(pool.estimate.solAt)}</p>
          <p>+ {pool.estimate.usdc} USDC × ${pool.estimate.usdcUsd} · {stamp(pool.estimate.usdcAt)}</p>
          {!!pool.tape?.flagged && <p className="text-amber-200">{pool.tape.flagged}/{pool.tape.count} {t("bị gắn cờ", "flagged")}</p>}
          {i === 1 && size.exposure?.pools.filter(p => p.address === pool.address).map(p =>
            <p key={p.address}>{p.notionalUsd.toSignificantDigits(6).toString()} USDC · ≈ {p.pct.toSignificantDigits(4).toString()}%</p>)}
        </div> : pool ? <>
          <a href={"https://www.geckoterminal.com/solana/pools/" + pool.address} target="_blank" rel="noreferrer"
            className="text-accent hover:underline">{provider(pool.source)} ↗</a>
          <span>TVL {money(pool.reserve)}</span>
          {i === 1 && size.exposure?.pools.filter(p => p.address === pool.address).map(p =>
            <span key={p.address} className="font-mono text-zinc-200">{p.notionalUsd.toSignificantDigits(6).toString()} USDC · {p.pct.toSignificantDigits(4).toString()}% TVL</span>)}
          {pool.tape?.flagged != null && <span className={pool.tape.flagged ? "text-amber-200" : ""}>{pool.tape.flagged}/{pool.tape.count} {t("bị gắn cờ", "flagged")}</span>}
          <span>{t("KL 1h", "1h vol")} {pct(pool.activity.changePct)} ({money(pool.activity.hourly)} / {money(pool.activity.baseline)})</span>
          {pool.activity.sellPct !== null && <span>{t("Lệnh bán", "Sells")} {number(pool.activity.sellPct)}%</span>}
          <span>{stamp(pool.observedAt)}</span>
          {supportsEvents(pool.dex) && <div className="w-full"><Flow pool={pool} now={now} /></div>}
        </> : <span className="text-zinc-400">{t("Chưa xác minh pool", "Pool unverified")}</span>}
      </div>)}
    </div>)}
  </div>;
}
