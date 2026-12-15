import { z } from "zod";
import type { OhlcvCandle } from "../types";

const token = z.object({ address: z.string().min(1) });
const price = z.number().finite().positive();
const payload = z.object({
  meta: z.object({ base: token, quote: token }),
  data: z.object({ attributes: z.object({
    ohlcv_list: z.array(z.tuple([z.number().int().nonnegative(), price, price, price, price,
      z.number().finite().nonnegative()])).max(120),
  }) }),
});

/** Canonical, credential-free paths for the cache and the replay snapshot. */
export function poolReplayPath(
  address: string, timeframe: "day" | "hour", currency: "usd" | "token", before: number,
  token: "base" | "quote" = "base",
) {
  const query = new URLSearchParams({
    aggregate: timeframe === "day" ? "1" : "4",
    limit: "91", before_timestamp: String(before), token, currency,
    include_empty_intervals: "false",
  });
  return `/networks/solana/pools/${encodeURIComponent(address)}/ohlcv/${timeframe}?${query}`;
}

export const DAY_SEC = 86_400;
export const FOUR_HOURS_SEC = 14_400;
export const ROLLOVER_GRACE_MS = 600_000;
/** Both feed validation and saved panels label the UTC open, not the close. */
export function candleDateLabel(timestamp: number, step: number) {
  if (!Number.isSafeInteger(timestamp) || timestamp < 0 || timestamp >= 253402300800 || timestamp % step !== 0) return;
  const iso = new Date(timestamp * 1000).toISOString();
  return step === DAY_SEC ? iso.slice(0, 10) : iso.slice(0, 13).replace("T", " ") + "h";
}

export const boundary = (ms: number, step: number) => Math.floor(ms / 1000 / step) * step;
export type CandleError = "invalid-candle" | "pool-mismatch" | "conflicting-candles" | "missing-intervals" | "stale-history";
type Options = {
  baseMint: string;
  quoteMint: string;
  through: number; // exclusive UTC boundary of the latest complete interval
  step: number;
  rejectDuplicates?: boolean;
};

/** Read provider rows once. The caller decides whether it may count isolated bars
 * (threshold touches), or needs a complete series (returns and LP accounting). */
export function closedCandles(json: unknown, options: Options):
  { error: CandleError; candles?: never } | { candles: OhlcvCandle[]; error?: never } {
  const { through, step, baseMint, quoteMint, rejectDuplicates } = options;
  const parsed = payload.safeParse(json);
  if (!parsed.success || !Number.isSafeInteger(through) || through <= 0 ||
      ![DAY_SEC, FOUR_HOURS_SEC].includes(step) || through % step) return { error: "invalid-candle" };
  const { meta, data } = parsed.data;
  if (!baseMint || !quoteMint || baseMint === quoteMint ||
      meta.base.address !== baseMint || meta.quote.address !== quoteMint) return { error: "pool-mismatch" };
  const seen = new Map<number, OhlcvCandle>();
  for (const [timestamp, open, high, low, close, volume] of data.attributes.ohlcv_list) {
    if (!timestamp || timestamp % step || timestamp > through) return { error: "invalid-candle" };
    if (timestamp === through || timestamp < through - 91 * step) continue;
    if (low > Math.min(open, close) || high < Math.max(open, close)) return { error: "invalid-candle" };
    const prev = seen.get(timestamp);
    if (prev && (rejectDuplicates || prev.open !== open || prev.high !== high || prev.low !== low ||
        prev.close !== close || prev.volume !== volume)) return { error: "conflicting-candles" };
    const dateLabel = candleDateLabel(timestamp, step);
    if (!dateLabel) return { error: "invalid-candle" };
    seen.set(timestamp, { timestamp, open, high, low, close, volume, dateLabel });
  }
  return { candles: [...seen.values()].sort((a, b) => a.timestamp - b.timestamp) };
}

export function seriesError(bars: readonly OhlcvCandle[], through: number, step: number): CandleError | null {
  if (!bars.length || bars.at(-1)?.timestamp !== through - step) return "stale-history";
  for (let i = 0; i < bars.length; i++) {
    if (!Number.isFinite(bars[i]?.close) || bars[i].close <= 0) return "invalid-candle";
    if (bars[i].timestamp !== through - (bars.length - i) * step) return "missing-intervals";
  }
  return null;
}

/** Allow exactly a 1-candle lag for <10 minutes right after a UTC 4h/daily rollover. */
export function seriesErrorWithGrace(
  bars: readonly OhlcvCandle[],
  through: number,
  step: number,
  now = Date.now(),
): CandleError | null {
  const err = seriesError(bars, through, step);
  if (err === "stale-history" && now >= through * 1000 && now - through * 1000 < ROLLOVER_GRACE_MS) {
    return seriesError(bars, through - step, step);
  }
  return err;
}
