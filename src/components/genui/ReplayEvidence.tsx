import { formatGenUiValue, type EvaluatedHistoricalBacktestWidget } from "@/lib/genui-engine";
import { useLanguage } from "@/lib/i18n";
import { QUOTE_RELATIVE_TOLERANCE } from "@/lib/genui/replay-series";

export function ReplayEvidence({ replay }: { replay: EvaluatedHistoricalBacktestWidget }) {
  const { t } = useLanguage();
  const { market, points, effectiveFeeAprPct, totalFeesUsd, inRangePct } = replay;
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last) return null;

  return (
    <div className="mb-2 space-y-1 text-[11px] leading-snug text-zinc-400">
      <div>
        <span className="text-amber-300">{t("Mô hình CLMM", "CLMM model")}</span>
        {" · "}{t("Vốn đầu kỳ", "Start")} {formatGenUiValue(first.strategyUsd, "usd")}
        {" · "}{t("Phí giả định", "Modeled fees")} {formatGenUiValue(totalFeesUsd, "usd")}
        {" · "}{t("Chưa trừ trượt giá, phí giao dịch, phí mạng và tái cân bằng.", "Excludes slippage, trading, network and rebalancing costs.")}
      </div>
      <details data-testid="lp-replay-evidence">
        <summary className="cursor-pointer text-zinc-300">
          {t("Nguồn giá và giả định", "Price source & assumptions")}
          {market && <> · <span className="capitalize">{market.dexId}</span> · {market.intervalSeconds / 3600}h · {first.d} – {last.d} UTC</>}
        </summary>
        <div className="mt-1 space-y-1 border-l border-border pl-2">
          {!market && <p className="text-amber-300">{t(
            "Bản lưu cũ chưa có đối chứng tỷ giá. Mô hình giữ nguyên giá trị USD của token định giá. Chạy lại để định giá cả hai token.",
            "This older snapshot lacks a price cross-check and holds the quote side at a constant USD value. Rerun to price both tokens at every close."
          )}</p>}
          {market && <>
            <p>{t(
              `Giá từ pool ${market.baseSymbol}/${market.quoteSymbol}. Định giá USD cả hai token tại từng lần đóng nến. Ngày trên biểu đồ là lúc mở nến.`,
              `Prices from the ${market.baseSymbol}/${market.quoteSymbol} pool. Both tokens are marked in USD at each close. Dates identify candle opens.`
            )}</p>
            {market.paths && <p data-testid="replay-price-check">{t(
              `Giá USD của ${market.quoteSymbol} được suy ra từ giá USD của ${market.baseSymbol} chia cho tỷ giá cặp. Đã đối chiếu từng nến với giá USD trực tiếp của ${market.quoteSymbol} từ cùng nguồn, dung sai ${QUOTE_RELATIVE_TOLERANCE * 1e6} phần triệu. Sai lệch chung của nguồn vẫn có thể xảy ra.`,
              `USD per ${market.quoteSymbol} is USD per ${market.baseSymbol} divided by the pair price. Each close was checked against the same provider’s direct ${market.quoteSymbol} USD price within ${QUOTE_RELATIVE_TOLERANCE * 1e6} ppm. A shared pricing error can still pass.`
            )}</p>}
            <dl className="grid grid-cols-[auto_1fr] gap-x-2 font-mono text-[10px]">
              <dt>Pool</dt><dd className="break-all select-text">{market.address}</dd>
              <dt>{market.baseSymbol}</dt><dd className="break-all select-text">{market.baseMint}</dd>
              <dt>{market.quoteSymbol}</dt><dd className="break-all select-text">{market.quoteMint}</dd>
            </dl>
          </>}
          <p>{t(
            "Giữ nguyên số lượng hai token ban đầu làm chuẩn. Giá đóng nến có thể bỏ sót sụt giảm trong phiên.",
            "HODL keeps the same starting quantities. Close-to-close drawdown can miss intrabar losses."
          )}</p>
          <p>{t(
            "Chênh lệch được tính trước khi làm tròn. Trừ hai số USD đang hiển thị có thể lệch 0,01 USD.",
            "The difference is calculated before rounding. Subtracting the displayed USD values can differ by one cent."
          )}</p>
          <p>{t(
            `APR hiệu dụng giả định ${effectiveFeeAprPct.toFixed(2)}% trên vốn ban đầu. Tỷ lệ giao giữa biên giá nến và khung LP trung bình ${inRangePct.toFixed(1)}%. Không đo được thời gian thực trong khung hoặc phí thực thu.`,
            `Assumed effective APR ${effectiveFeeAprPct.toFixed(2)}% on starting capital. Mean candle overlap with the LP band ${inRangePct.toFixed(1)}%. Actual time in range and earned pool fees are unknown.`
          )}</p>
        </div>
      </details>
    </div>
  );
}

const quantity = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 6 });
const change = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 6, signDisplay: "exceptZero" });

export function ReplayInventory({ replay }: { replay: EvaluatedHistoricalBacktestWidget }) {
  const { t } = useLanguage();
  const { inventory, market } = replay;
  if (!inventory || !market) return null;
  const { initial, final, atClose } = inventory;
  const status = atClose === "above"
    ? t(`Vượt biên trên · Chỉ còn ${market.quoteSymbol}`, `Above range · All ${market.quoteSymbol}`)
    : atClose === "below"
      ? t(`Dưới biên dưới · Chỉ còn ${market.baseSymbol}`, `Below range · All ${market.baseSymbol}`)
      : t("Trong khung giá", "In range");

  return (
    <div className="mt-2 border-t border-border pt-2 text-[11px]" data-testid="replay-inventory">
      <div className="flex flex-wrap justify-between gap-x-2 gap-y-1">
        <span className="font-medium text-zinc-300">{t("Vốn LP chưa gồm phí", "LP inventory before fees")}</span>
        <span className={atClose === "inside" ? "text-zinc-400" : "text-amber-300"}>{status}</span>
      </div>
      <table className="mt-1 w-full text-right tabular-nums text-zinc-300">
        <thead className="text-zinc-400">
          <tr>
            <th className="text-left font-normal">Token</th>
            <th className="font-normal">{t("Đầu kỳ", "Start")}</th>
            <th className="font-normal">{t("Cuối kỳ", "End")}</th>
            <th className="font-normal">{t("Thay đổi", "Change")}</th>
          </tr>
        </thead>
        <tbody>
          {(["base", "quote"] as const).map(side => (
            <tr key={side}>
              <th scope="row" className="max-w-16 break-all text-left font-medium">
                {side === "base" ? market.baseSymbol : market.quoteSymbol}
              </th>
              <td>{quantity.format(initial[side])}</td>
              <td>{quantity.format(final[side])}</td>
              <td>{change.format(final[side] - initial[side])}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

