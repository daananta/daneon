"use client";

import { sellLimit } from "@/lib/market-risk/exit-review";
import { useLanguage } from "@/lib/i18n";
import { comparisonIsCurrent, type compareCosts } from "@/lib/order-size-comparison";
import { formatQuoteAtoms, formatQuoteDelta, quoteChangeMath } from "@/lib/quote-display";
import type { ComparisonRow } from "@/lib/round-trip-quotes";
import type { Evidence } from "./useMarketEvidence";
import { RouteEvidence, RouteLabel } from "./MarketEvidence";
import type { SizeProps } from "./OrderSizeComparison";

interface RowsProps extends SizeProps {
  report: Evidence;
  rows: ComparisonRow[];
  costs: ReturnType<typeof compareCosts>;
  limitBps: number | null;
  capBps: number | null;
  startedAt: number;
}

const columns = "md:grid-cols-[1fr_1.65fr_1.45fr_2fr_1fr] md:gap-x-5";

export function OrderSizeRows({ rows, costs, report, ...props }: RowsProps) {
  const { t } = useLanguage();
  const { quoteSymbol, baseSymbol } = props;
  return (
    <div className="overflow-hidden rounded-lg border border-border bg-surface-0">
      <div className={`hidden items-center bg-surface-2 px-4 py-2.5 text-xs text-zinc-400 md:grid ${columns}`}>
        <span>{t("Chi", "Spend")} · {quoteSymbol}</span>
        <span className="truncate">{t("Dự nhận", "Est. receive")} · {baseSymbol}</span>
        <span>{t("Bán lại", "Sell back")} · {quoteSymbol}</span>
        <span className="flex items-center justify-between">
          {t("Hai chiều", "Round trip")}
          {costs.marker !== null && <span className="flex items-center gap-1.5">
            <span className="h-3 w-px bg-zinc-200" />{t("Ngưỡng", "Limit")}
          </span>}
        </span>
      </div>
      <div className="divide-y divide-border">
        {rows.map((row, index) => (
          <SizeRow key={row.amountRaw} {...props} size={report.sizes[index]} loading={report.loading} now={report.now} row={row} marker={costs.marker} cost={costs.series[index]} />
        ))}
      </div>
    </div>
  );
}

function impact(pct: number) {
  return pct.toLocaleString("en-US", { maximumFractionDigits: 4 }) + "%";
}

type RowProps = Omit<RowsProps, "rows" | "costs" | "report"> & {
  size: Evidence["sizes"][number];
  loading: boolean;
  now: number;
  row: ComparisonRow;
  cost: RowsProps["costs"]["series"][number];
  marker: number | null;
};

function SizeRow({
  market, baseSymbol, quoteSymbol, busy, onChoose, row, cost, marker, limitBps, capBps, startedAt, size, loading, now,
}: RowProps) {
  const { t } = useLanguage();
  const { intent, quoteDecimals, baseDecimals } = market.request;
  const { amountRaw, entry, exit } = row;
  const amount = formatQuoteAtoms(amountRaw, quoteDecimals);
  const selected = amountRaw === intent.amountRaw;
  const peakImpact = entry && exit ? Math.max(entry.priceImpactPct, exit.exitImpactPct) : null;
  const highImpact = peakImpact !== null && peakImpact >= 10;
  const exposure = size.exposure;
  const tvl = capBps ? sellLimit(exposure, capBps) : null;
  const estimated = exposure?.pools.some(p => p.estimated);
  const peakBasis = exposure?.peak?.estimated ? t("dự trữ ước tính", "est. reserves") : "TVL";
  const warn = highImpact || cost?.fits === false || tvl === "over" || tvl === "unknown";
  const ink = warn ? "text-amber-300" : cost?.fits ? "text-up" : "text-zinc-300";
  const bar = warn ? "bg-amber-300" : cost?.fits ? "bg-up" : "bg-zinc-500";
  return (
    <div data-testid="size-row" className="px-3 py-2 text-xs [overflow-wrap:anywhere] md:px-4 md:py-3">
      <div className={`grid grid-cols-2 items-center gap-x-2 gap-y-1.5 ${columns}`}>
        <span className="font-mono text-base font-semibold text-zinc-100 md:text-lg">
          {amount}<span className="ml-1 text-xs md:hidden">{quoteSymbol}</span>
        </span>
        <div className="col-start-2 row-start-1 text-right md:col-start-5">
          {selected ? <span className="text-zinc-400">{t("Đang chọn", "Current size")}</span> : exit && (
            <button type="button" disabled={busy} data-testid="use-size"
              className="min-h-8 rounded-md border border-accent/25 bg-accent/10 px-3 font-medium text-accent transition hover:bg-accent/20 disabled:opacity-50"
              aria-label={t(`Điền ${amount} ${quoteSymbol}`, `Use ${amount} ${quoteSymbol}`)}
              onClick={() => {
                if (!comparisonIsCurrent(startedAt, Date.now())) return;
                onChoose(amount.replaceAll(",", ""), {
                  intent: { ...intent, amountRaw }, returnedRaw: exit.returnedRaw, costBps: limitBps, capBps,
                });
              }}>
              {t("Điền", "Use size")}
            </button>
          )}
        </div>
        <div className="space-y-1 self-start">
          <p className="truncate text-zinc-400 md:hidden">{t("Dự nhận", "Est. receive")} · {baseSymbol}</p>
          {entry ? <>
            <p className="font-mono text-[13px] text-zinc-100 lg:text-sm">{formatQuoteAtoms(entry.outAmount, baseDecimals)}</p>
            {entry.dexLabels?.length > 0 && <p className="hidden truncate text-zinc-400 md:block" title={entry.dexLabels.join(" · ")}>
              {entry.dexLabels.join(" · ")}
            </p>}
          </> : <span className="text-amber-300">{t("Thiếu giá mua", "No verified buy")}</span>}
        </div>
        <div className="space-y-1 text-right md:text-left">
          <p className="text-zinc-400 md:hidden">{t("Bán lại", "Sell back")} · {quoteSymbol}</p>
          {exit ? <>
            <p className="font-mono text-[13px] font-medium text-zinc-50 lg:text-sm">{formatQuoteAtoms(exit.returnedRaw, quoteDecimals)}</p>
            <p className="font-mono text-zinc-400">{formatQuoteAtoms(exit.deltaRaw, quoteDecimals, true)} {quoteSymbol}</p>
          </> : <span className="text-amber-300">{entry ? t("Thiếu giá bán lại", "No verified exit") : "—"}</span>}
        </div>
        {exit && cost && <div className={`col-span-2 space-y-2 md:col-span-1 ${ink}`}>
          <div className="flex flex-wrap items-baseline justify-between gap-1">
            <strong className="font-mono text-[15px] text-zinc-100">{formatQuoteDelta(exit.changePct, cost.fits === false ? limitBps : null)}</strong>
            {cost.fits !== null && <span>{!cost.fits ? t("Vượt chi phí", "Over cost limit")
              : tvl === "over" ? t("Vượt trần TVL", "Over TVL cap")
              : tvl === "unknown" ? t("Thiếu TVL tuyến bán", "Sell TVL unknown")
              : tvl === "fits" && estimated ? t("Đạt với ước tính", "Fits with estimate")
              : tvl === "fits" ? t("Đạt hai ngưỡng", "Within both limits") : t("Phí trong ngưỡng", "Cost fits")}</span>}
          </div>
          <div aria-hidden className="relative h-1.5 rounded-sm bg-white/10">
            <div className={`h-full rounded-sm ${bar}`} style={{ width: cost.width + "%" }} />
            {marker !== null && <div className="absolute -top-1 h-3.5 w-px -translate-x-1/2 bg-zinc-100" style={{ left: marker + "%" }} />}
          </div>
        </div>}
      </div>
      {entry && exit && <details className="mt-2 text-zinc-400">
        <summary className="cursor-pointer hover:text-zinc-200">
          <span className="inline-flex max-w-[94%] flex-wrap items-center gap-x-4 gap-y-1">
          <span>
          {t("Tác động mua / bán", "Buy / sell impact")}{" "}
          <span className={peakImpact !== null && peakImpact >= 1 ? "text-amber-300" : "text-zinc-300"}>
            {impact(entry.priceImpactPct)} / {impact(exit.exitImpactPct)}
          </span>
          </span>
          <RouteLabel size={size} loading={loading} />
          {tvl && exposure?.peak && <span className={tvl === "over" ? "text-amber-200" : "text-zinc-400"}>
            {t("Bán", "Exit")} · {exposure.peak.venue} · {!exposure.complete && "≥ "}{exposure.peak.pct.toSignificantDigits(4).toString()}% {peakBasis}
          </span>}
          </span>
        </summary>
        <div className="mt-2 grid gap-2 rounded-md bg-surface-2 p-3 sm:grid-cols-2">
          <p className="break-all font-mono sm:col-span-2">Jupiter · {quoteChangeMath(amountRaw, exit.returnedRaw)}</p>
          <p>{t("Trượt giá tối đa mỗi lượt", "Slippage per leg")} {intent.slippageBps / 100}%</p>
          <p>{t("Nhận tối thiểu", "Min. receive")} {formatQuoteAtoms(entry.otherAmountThreshold, baseDecimals)} {baseSymbol}</p>
          {exposure?.peak && <p>{t("Tỷ lệ cao nhất khi bán", "Peak sell share")} · {exposure.peak.venue} · {exposure.complete ? "≈ " : "≥ "}{exposure.peak.pct.toSignificantDigits(4).toString()}% {peakBasis}</p>}
          {!!entry.contextSlot && !!exit.slot && <p>Slots {entry.contextSlot} / {exit.slot}</p>}
        </div>
        <div className="mt-2 rounded-md bg-surface-2 p-3 leading-relaxed"><RouteEvidence size={size} now={now} /></div>
      </details>}
      {highImpact && <p className="mt-1 text-amber-300">
        {t("Tác động ≥10%. Vượt giới hạn ký ví thật.", "Impact ≥10%. Exceeds the live signing limit.")}
      </p>}
    </div>
  );
}
