"use client";

import { useLanguage } from "@/lib/i18n";
import { sellCoverage } from "@/lib/market-risk/route-exposure";
import { exitReview, mintReview } from "@/lib/market-risk/exit-review";
import { formatQuoteAtoms, formatQuoteDelta, quoteChangeMath } from "@/lib/quote-display";
import type { compareOrderSizes } from "@/lib/round-trip-quotes";
import { USDC_MINT } from "./helpers";
import type { SizeProps } from "./OrderSizeComparison";
import type { Evidence } from "./useMarketEvidence";

type Props = Pick<SizeProps, "market" | "quoteSymbol"> & {
  snapshot: Awaited<ReturnType<typeof compareOrderSizes>> | null;
  report: Evidence;
  now: number;
  limit: number | null;
  cap: string;
  setCap: (value: string) => void;
  capBps: number | null;
  allowEstimate: boolean;
  setAllowEstimate: (allow: boolean) => void;
};
const pct = (n?: number | null) => n == null ? "—" : n.toFixed(2) + "%";
const formatSource = (source?: string | null) =>
  source === "coingecko-pro"
    ? "CoinGecko Pro"
    : source === "geckoterminal-public"
      ? "GeckoTerminal"
      : source === "solana-rpc+coingecko"
        ? "RPC + CoinGecko"
        : source === "solana-rpc"
          ? "Solana RPC"
          : source || "—";

export function ExitIntelligence({ market, quoteSymbol, snapshot, report, now, limit, cap, setCap, capBps, allowEstimate, setAllowEstimate }: Props) {
  const { t } = useLanguage();
  const { intent, quoteDecimals } = market.request;
  const usdc = intent.inputMint === USDC_MINT && quoteDecimals === 6;
  const invalid = !!cap.trim() && !capBps;
  const estimate = report.sizes.flatMap(s => s.exit).find(h => h.pool?.estimate)?.pool;
  const exposures = report.sizes.map(s => s.exposure);
  const review = invalid ? null : exitReview(snapshot, now, limit, capBps, exposures, usdc);
  const index = review?.best ?? -1;
  const best = snapshot?.rows[index];
  const size = report.sizes[index];
  const rpc = mintReview(intent.outputMint, market.rpc, now);
  const score = report.quality?.score;
  const impact = best?.entry && best.exit && Math.max(best.entry.priceImpactPct, best.exit.exitImpactPct) >= 10;
  const warnings = !!(impact || rpc?.flags.length || report.common.length || size?.lead || report.quality?.honeypot || (score != null && score < 45));
  const partial = !rpc?.slot || report.quality?.honeypot == null || report.incomplete || (usdc && !size?.exposure?.complete) || size?.partial || score == null || report.holders?.top40 == null;
  const status = !review?.priced || (!best && review.unknown > 0) ? t("Chưa đủ dữ liệu", "Insufficient data")
    : !best ? t("Chưa có mức phù hợp", "No qualifying quote")
    : warnings ? t("Có cảnh báo", "Review warnings")
    : partial ? t("Kiểm tra một phần", "Partial checks") : t("Đã đối chiếu", "Checks available");
  const coverage = size && sellCoverage(size.exit);
  const exposure = size?.exposure;
  const peak = exposure?.peak;
  const focus = size ?? report.sizes.find((_, i) => snapshot?.rows[i].amountRaw === intent.amountRaw);
  const showVenueMismatch = !!focus?.exit.length && focus.exit.every(h => h.hop.ammKey && h.hop.ammKey !== market.poolAddress);
  return (
    <section data-testid="exit-intelligence" className="space-y-2 rounded-lg border border-white/10 bg-surface-0 px-3 py-2.5 text-xs">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div aria-live="polite">
          <div className="text-zinc-400">{t("Mức lớn nhất đã thử trong các giới hạn", "Largest tested size within limits")}</div>
          <div className="mt-1 flex flex-wrap items-baseline gap-2">
            <strong className="font-mono text-lg text-zinc-100">{best ? formatQuoteAtoms(best.amountRaw, quoteDecimals) + " " + quoteSymbol : "—"}</strong>
            {best?.exit && <span className="font-mono">{formatQuoteDelta(best.exit.changePct)}</span>}
            <span className={warnings || partial || !best ? "text-amber-300" : "text-zinc-300"}>{status}</span>
          </div>
          {peak && <p data-testid="peak-sell-pool" className="mt-1 font-mono text-zinc-300">
            {t("Bán", "Exit")} · {peak.venue} · {!exposure.complete && "≥ "}{peak.pct.toSignificantDigits(4).toString()}% {peak.estimated
              ? t("dự trữ ước tính", "est. reserves") : "TVL"}
          </p>}
        </div>
        {usdc && <label className="flex items-center gap-2 text-zinc-400">
          {t("Trần TVL mỗi pool bán (%)", "Max share per sell pool (%)")}
          <span className="flex items-center rounded border border-border px-2 focus-within:border-accent">
            <input aria-invalid={invalid} data-testid="exit-tvl-cap" inputMode="decimal" maxLength={6}
              className="w-16 bg-transparent py-1.5 text-right font-mono text-base text-zinc-100 outline-none aria-invalid:text-amber-300"
              placeholder={t("Tắt", "Off")} value={cap} onChange={e => setCap(e.target.value)} />
          </span>
        </label>}
      </div>
      {usdc && estimate?.estimate && <div data-testid="bison-reserves" className="space-y-1 text-zinc-400">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="font-mono text-zinc-200">BisonFi · ≈ {estimate.reserve.toLocaleString("en-US", {
            style: "currency", currency: "USD", maximumFractionDigits: 0 })}</span>
          <span>{t("Dự trữ ước tính", "Est. reserves")} · RPC + CoinGecko</span>
        </div>
        {!!capBps && <label className="flex items-start gap-2">
          <input type="checkbox" data-testid="allow-reserve-estimate" checked={allowEstimate}
            onChange={e => setAllowEstimate(e.target.checked)} className="mt-0.5 accent-accent" />
          {t("Dùng ước tính BisonFi cho trần TVL trong bảng này", "Use BisonFi estimate for this TVL comparison")}
        </label>}
      </div>}
      {invalid && <p className="text-amber-300">{t("Nhập 0,01–100% hoặc để trống.", "Enter 0.01–100% or leave blank.")}</p>}
      {!!review?.unknown && <p data-testid="unknown-exits" className="text-amber-300">
        {review.unknown} {t("mức bị loại vì chưa đủ dữ liệu cho trần TVL.", "excluded due to insufficient TVL data.")}</p>}
      {!!showVenueMismatch && <p className="text-zinc-400">{t("Tuyến bán không khớp pool đang xem", "Sell route differs from chart pool")} · {market.dex}</p>}
      <div className="flex flex-wrap gap-x-4 gap-y-1 border-t border-border pt-2 text-zinc-400">
        <span>Top 40 {report.wrappedSol && "WSOL "}<b className="font-mono text-zinc-200">{pct(report.holders?.top40)}</b></span>
        <span>GT Score <b className={score != null && score < 45 ? "text-amber-300" : "font-mono text-zinc-200"}>{score == null ? "—" : (score < 45 && score >= 44.95 ? "<45" : score.toFixed(1)) + "/100"}</b></span>
        {size && <span>{t("Chặng khớp pool", "Pool matches")} {size.matched}/{size.total}</span>}
        {coverage && coverage.total > 0 && <span>
          {t("Chặng bán có TVL", "Sell hops with TVL")} {coverage.tvl}/{coverage.total}
          {coverage.estimates > 0 && t(` · ${coverage.estimates} ước tính riêng`, ` · ${coverage.estimates} estimated separately`)}
        </span>}
        <span>RPC · {rpc ? rpc.program : t("Chưa xác minh", "Unverified")}</span>
      </div>
      {review && capBps && <p className="font-mono text-zinc-300">
        {t("Trong cả hai giới hạn", "Within both limits")} · {snapshot?.rows.filter((_, i) => review.eligible[i])
          .map(row => formatQuoteAtoms(row.amountRaw, quoteDecimals) + " " + quoteSymbol).join(" · ") || "—"}
      </p>}
      {report.quality?.honeypot && <p className="text-down">CoinGecko · Honeypot</p>}
      {!!rpc?.flags.length && <p className="text-amber-300">{rpc.flags.join(" · ")}</p>}
      <p className="text-zinc-400">{t("Chỉ lọc theo chi phí và giới hạn TVL đã nhập. TVL không bảo đảm bán được.",
        "Screens by cost and optional TVL cap only. Pool TVL cannot guarantee an exit.")}</p>
      <details className="text-zinc-400">
        <summary className="cursor-pointer text-accent">{t("Xem phép tính và nguồn", "Show your math")}</summary>
        <div className="mt-2 space-y-1 break-words leading-relaxed">
          {best?.entry && best.exit && <p className="font-mono text-zinc-200">Jupiter · {quoteChangeMath(best.amountRaw, best.exit.returnedRaw)} · {t("đơn vị nhỏ nhất", "atomic units")} · {t("trượt giá", "slippage")} {intent.slippageBps} bps
            {" · "}Slots {best.entry.contextSlot ?? "—"} / {best.exit.slot ?? "—"}</p>}
          {usdc && <p>{t(
            "Chia vốn USDC theo lượng token đầu vào từng nhánh bán, cộng các chặng cùng pool. Mỗi tỷ lệ = vốn phân bổ ÷ TVL pool × 100%. Thiếu một chặng thì không xác nhận đạt trần.",
            "Allocate USDC by raw input amounts at each sell split. Sum repeated pools. Share = allocated USDC ÷ pool TVL × 100%. Every sell hop must be covered to pass the cap.")}</p>}
          {exposure?.pools.map(p => <p key={p.address} className="font-mono">{p.venue}{p.estimated && t(" (ước tính)", " (estimated)")} · {p.notionalUsd.toSignificantDigits(8).toString()} USDC ÷ {p.tvl} USD × 100% ≈ {p.pct.toSignificantDigits(5).toString()}%</p>)}
          {estimate?.estimate && <p>{t(
            "Dự trữ BisonFi = WSOL × giá WSOL + USDC × giá USDC. Đây là số dư hai kho, chưa biết độ sâu khớp lệnh.",
            "BisonFi reserves = WSOL × WSOL price + USDC × USDC price. The two vault balances do not establish executable depth.")}</p>}
          {rpc && <p>Solana RPC · {new Date(rpc.at).toISOString().slice(11,19)} UTC · Slot {rpc.slot ?? "—"}</p>}
          {report.quality && <p>{formatSource(report.quality.source)} · GT Score · {new Date(report.quality.observedAt).toISOString().slice(11,19)} UTC</p>}
          <p>{t("DaNeon cảnh báo khi GT Score dưới 45. Kiểm tra honeypot", "DaNeon flags GT Score below 45. Honeypot check")} · {report.quality?.honeypot == null
            ? t("Chưa rõ", "Unknown") : report.quality.honeypot ? t("Có cảnh báo", "Flagged") : t("Chưa thấy cờ", "No flag")}</p>
          {report.holders?.top40 != null && <p>{formatSource(report.holders.source)} · Top 40 {report.wrappedSol && "WSOL "}= 1–10 + 11–20 + 21–40 · {new Date(report.holders.updatedAt).toISOString().slice(0,16).replace("T", " ")} UTC</p>}
          {rpc?.flags.some(f => f.startsWith("TransferFee")) && <p className="text-amber-200">
            {t("Phí chuyển là cấu hình mint, có thể áp dụng từ kỳ sau.", "Transfer fee is a mint setting and may start in a future epoch.")}</p>}
          <p>{t("Hai báo giá độc lập, trước phí mạng. 1 USDC ≈ $1. Không trừ phí chuyển lần hai. Quyền đóng băng hay hook cần kiểm tra riêng.",
            "Independent quotes before network fees. 1 USDC ≈ $1. No extra fee deduction. Freeze authority or a hook warrants separate review.")}</p>
        </div>
      </details>
    </section>
  );
}
