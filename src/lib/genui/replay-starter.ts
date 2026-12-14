/** Shared by the starter card and deterministic server routing. */
export function lpReplayPrompt(pair: string, locale: "vi" | "en") {
  return locale === "vi"
    ? `Backtest 90 ngày lịch sử thật CoinGecko cho chiến lược LP ${pair} ±15% vốn $5,000 so với giữ nguyên rổ token ban đầu (HODL)`
    : `Run a real 90-day CoinGecko historical backtest comparing $5,000 ${pair} ±15% CLMM LP vs holding the initial token mix (HODL)`;
}
