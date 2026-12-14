import { formatGenUiValue } from "@/lib/genui-engine";
import type { EvaluatedHistoricalBacktestWidget } from "./historical-backtest";

export function replaySourceLabel(replay: EvaluatedHistoricalBacktestWidget) {
  // Unbound snapshots may carry their own provider or cache annotation.
  if (!replay.market) return replay.source;
  if (replay.source === "geckoterminal-public") return "GeckoTerminal";
  if (replay.source === "coingecko-pro") return "CoinGecko Pro";
  return replay.source;
}

export function replaySpan(seconds: number, vi: boolean) {
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3600);
  return [days && (vi ? days + " ngày" : days + "d"), hours && (vi ? hours + " giờ" : hours + "h")]
    .filter(Boolean).join(" ") || (vi ? "<1 giờ" : "<1h");
}

export function unavailableReplay(source: string, vi: boolean, market?: EvaluatedHistoricalBacktestWidget["market"]) {
  if (source === "insufficient-history" && market?.requestedDays !== undefined) {
    const requested = replaySpan(market.requestedDays * 86_400, vi);
    const available = market.availableSeconds ? replaySpan(market.availableSeconds, vi) : (vi ? "0 ngày" : "0d");
    return vi
      ? "Bạn yêu cầu " + requested + " nhưng các nến của cặp chỉ phủ " + available + ". Hãy chọn kỳ ngắn hơn hoặc pool khác."
      : "You requested " + requested + " but the pair’s closes cover only " + available + ". Choose a shorter period or another pool.";
  }
  if (source === "period-mismatch" || source === "unsupported-period") return vi
    ? "Chuỗi nến không khớp kỳ yêu cầu. Hãy chạy lại với kỳ từ 1 đến 90 ngày."
    : "The closes do not match the requested period. Rerun with a period of 1 to 90 whole days.";
  if (source === "synthetic-source" || source === "fallback") return vi
    ? "Chuỗi này được đánh dấu là dữ liệu mô phỏng. Hãy tải lại nến gốc để xem kết quả lịch sử."
    : "These prices are marked as simulated. Reload original candles to view historical returns.";
  if (source === "invalid-replay") return vi
    ? "Bản lưu thiếu bảng lịch sử LP hoặc có dữ liệu mâu thuẫn. Hãy chạy lại backtest."
    : "The saved LP replay is missing or inconsistent. Rerun the backtest.";
  if (source === "unverified-source") return vi
    ? "Không xác minh được nguồn nến trong bản lưu. Hãy chạy lại backtest."
    : "The saved candle source is missing or inconsistent. Rerun the backtest.";
  if (source === "unsupported-capital") return vi
    ? "Hãy nhập vốn bằng USD hoặc một trong hai token của pool để xác định giá trị đầu kỳ."
    : "Enter USD or a quantity of either pool token to value the starting capital.";
  if (source === "invalid-capital") return vi
    ? "Nhập số vốn lớn hơn 0 để tính kết quả."
    : "Enter a positive starting amount to run the replay.";
  if (source === "pool-mismatch") return vi
    ? "Dữ liệu không khớp với pool và hai mint đã chọn. Hãy chọn lại đúng pool."
    : "Market data does not match the selected pool and both mints. Reselect the pool.";
  if (source === "unverified-price") return vi
    ? "Thiếu thông tin đơn vị giá hoặc giá USD đối chứng trong bản lưu. Hãy chạy lại backtest."
    : "The saved replay lacks price units or direct USD observations. Rerun the backtest.";
  if (source === "price-mismatch") return vi
    ? "Giá USD suy ra từ cặp không khớp với giá USD trực tiếp tại cùng lần đóng nến. Chưa tính kết quả."
    : "The USD price implied by the pair disagrees with the direct USD price at the same close. No return was calculated.";
  if (source === "missing-quote" || source === "source-mismatch") return vi
    ? "Thiếu giá USD cùng thời điểm hoặc cùng nguồn để định giá cả hai token. Hãy thử lại."
    : "Both tokens need matching USD marks at each close from the same provider. Retry later.";
  if (source === "missing-intervals" || source === "stale-history") return vi
    ? "Thiếu nến hoặc dữ liệu đã cũ. Không thể tính phí LP và mức sụt giảm cho cả kỳ."
    : "Missing or stale bars prevent a full replay of fees and drawdown. Try a more active pool.";
  if (source === "invalid-candle" || source === "conflicting-candles") return vi
    ? "Nến có giá không hợp lệ, lệch mốc UTC hoặc trùng thời điểm nhưng khác giá. Hãy tải lại dữ liệu."
    : "Invalid prices, misaligned UTC timestamps or conflicting candles. Refresh the replay.";
  if (source === "unsupported-strategy") return vi
    ? "Chỉ hỗ trợ so sánh lịch sử cho một vị thế LP theo tỷ lệ token của khung giá. Hãy chạy riêng vị thế LP."
    : "Replay supports one LP with the range’s initial token mix. Run that position separately.";
  if (source === "rate-limited") return vi
    ? "CoinGecko giới hạn lượt tải nến (429). Hãy chạy lại backtest sau ít phút."
    : "CoinGecko candle requests are rate-limited (429). Rerun the backtest in a few minutes.";
  if (source === "provider-error") return vi
    ? "Không tải được nến CoinGecko. Hãy chạy lại backtest sau."
    : "Could not load CoinGecko candles. Rerun the backtest later.";
  return vi
    ? "Chưa đủ nến CoinGecko cho pool này. Thử lại sau hoặc chọn pool khác."
    : "Insufficient CoinGecko history for this pool. Retry later or choose another pool.";
}

export function describeLpReplay(replay: EvaluatedHistoricalBacktestWidget, vi: boolean) {
  if (replay.isSyntheticFallback || replay.points.length < 2) {
    return unavailableReplay(replay.source, vi, replay.market) + (vi
      ? " Kịch bản giả định vẫn dùng được, nhưng chưa có kết quả lịch sử."
      : " The what-if model is available. No historical return has been measured.");
  }
  const span = replaySpan(replay.elapsedSeconds, vi);
  const provider = replaySourceLabel(replay);
  const pair = replay.market ? `${replay.market.baseSymbol}/${replay.market.quoteSymbol} · ` : "";
  const pnl = formatGenUiValue(replay.netReturnUsd, "usd_signed");
  const hold = formatGenUiValue(replay.benchmarkReturnUsd, "usd_signed");
  const diff = formatGenUiValue(replay.alphaVsHodlUsd, "usd_signed");
  const drawdown = formatGenUiValue(replay.maxDrawdownPct, "pct_signed");
  return vi
    ? `${pair}Với ${replay.points.length} nến từ ${provider} trong ${span}, LP mô phỏng có PnL ${pnl}, giữ nguyên lượng token ban đầu có PnL ${hold}. Chênh lệch ${diff}. Sụt giảm tối đa theo giá đóng nến ${drawdown}. Phí LP ${formatGenUiValue(replay.totalFeesUsd, "usd")} theo APR giả định, chưa trừ chi phí giao dịch.`
    : `${pair}Across ${replay.points.length} bars from ${provider} over ${span}, modeled LP PnL was ${pnl}. Holding the starting tokens returned ${hold}, a difference of ${diff} for LP. Maximum close-to-close drawdown was ${drawdown}. Modeled fees of ${formatGenUiValue(replay.totalFeesUsd, "usd")} use assumed APR. Trading costs excluded.`;
}
