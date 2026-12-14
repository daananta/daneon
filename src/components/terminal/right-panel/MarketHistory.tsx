"use client";

import { useState } from "react";
import { formatUsdCompact } from "@/lib/format";
import { useLanguage } from "@/lib/i18n";
import { SOL_MINT, USDC_MINT } from "@/lib/solana-assets";
import type { SizeMarket } from "./OrderSizeComparison";
import { useHistory } from "./useMarketEvidence";

export function MarketHistory({ market }: { market: SizeMarket }) {
  const [show, setShow] = useState(false);
  const { t } = useLanguage();
  return <div className="border-t border-white/10 pt-2">
    <button type="button" className="min-h-8 font-medium text-accent" aria-expanded={show}
      data-testid="toggle-history-risk" onClick={() => setShow(!show)}>
      {show ? "− " : "+ "}{t("Biến động giá & holder", "Price stress & holders")}
    </button>
    {show && <History market={market} />}
  </div>;
}

const date = (at: number) => new Date(at).toISOString().slice(0, 16).replace("T", " ");

function History({ market }: { market: SizeMarket }) {
  const { t } = useLanguage();
  const { data, isLoading, isError } = useHistory(market);
  if (isLoading) return <p role="status">{t("Đang đọc lịch sử…", "Loading history…")}</p>;
  if (isError || !data) return <p>{t("Thiếu lịch sử", "History unavailable")}</p>;
  const { hour, day, trend, top } = data;
  const { intent, quoteDecimals } = market.request;
  const usdc = intent.inputMint === USDC_MINT ? Number(intent.amountRaw) / 10 ** quoteDecimals : null;
  return <div className="space-y-2" data-testid="price-stress">
    <p className="text-zinc-200">{t("Biến động giá đóng nến của pool đã chọn", "Selected pool · close-to-close moves")}
      {usdc !== null && " · " + formatUsdCompact(usdc)}</p>
    {([
      [t("Phân vị 5% theo giờ · 7 ngày", "5th percentile hour · 7d"), hour?.p05],
      [t("Giờ giảm mạnh nhất quan sát · 7 ngày", "Worst observed hour · 7d"), hour?.worst],
      [t("Ngày xấu nhất quan sát · 30 ngày", "Worst observed day · 30d"), day?.worst],
    ] as const).map(([name, n]) => <div className="flex flex-wrap justify-between gap-x-2" key={name}>
      <span>{name}</span>
      <span className={n !== undefined && n < 0 ? "font-mono text-down" : "font-mono text-zinc-200"}>
        {n == null ? "—" : n.toFixed(2) + "%" + (usdc !== null ? " · " + formatUsdCompact(usdc * n / 100) : "")}
      </span>
    </div>)}
    <p>{t("Chỉ so nến liền kề đã đóng. Bỏ qua khoảng trống. Chỉ tính giá, loại trừ phí và trượt giá.",
      "Adjacent closes only. Missing intervals are skipped. Price moves exclude fees and slippage.")}
      {usdc !== null && " 1 USDC ≈ $1."}</p>
    {[hour, day].map((bars, i) => bars && <p key={i}>{bars.source === "coingecko-pro" ? "CoinGecko Pro" : "GeckoTerminal"}
      {" · "}<span className={bars.observed < bars.count ? "text-amber-200" : ""}>{bars.observed}/{bars.count} × {i === 0 ? "1h" : "1d"}</span> · {date(bars.through)} UTC</p>)}
    <div className="border-t border-white/10 pt-2">
      <p>{intent.outputMint === SOL_MINT ? t("Tài khoản WSOL lớn nhất", "Largest WSOL account") : t("Địa chỉ lớn nhất", "Largest holder")} · {top ? top.pct.toFixed(2) + "% · " + date(top.updatedAt) + " UTC" : "—"}</p>
      <p>{intent.outputMint === SOL_MINT ? t("Số holder WSOL", "WSOL holder count") : t("Số holder", "Holder count")} · {trend ? <>
        {trend.start.count.toLocaleString("en-US")} → {trend.end.count.toLocaleString("en-US")}
        <br />{date(trend.start.at)} – {date(trend.end.at)} UTC
      </> : "—"}</p>
    </div>
  </div>;
}
