import { closedCandles } from "../market-risk/closed-candles";
import { fetchPoolReplayBars } from "../coingecko";
import type { SolanaPool } from "../types";
import {
  DAY_SECONDS, FOUR_HOURS, MAX_REPLAY_DAYS, normalizeReplaySeries, replayMarket, supportedReplayDays,
  type HistoricalCandlePoint, type ReplayMarket, type SeriesError,
} from "./replay-series";

type HistoryFailure = SeriesError | "pool-mismatch" | "rate-limited" |
  "provider-error" | "unavailable" | "stale-history" | "source-mismatch" | "insufficient-history" | "unsupported-period";
type History = {
  market: ReplayMarket;
  candles: HistoricalCandlePoint[];
  source: "coingecko-pro" | "geckoterminal-public" | HistoryFailure;
};

function readBars(json: unknown, market: ReplayMarket, before: number) {
  const parsed = closedCandles(json, { ...market, through: before + 1, step: market.intervalSeconds });
  if (parsed.error) return { error: parsed.error } as const;
  const bars = new Map<number, HistoricalCandlePoint>();
  for (const { timestamp: t, dateLabel: d, high: h, low: l, close: c } of parsed.candles) {
    // Keep both endpoints. N days of returns require N+1 daily closes (6N+1 at 4h).
    if (market.requestedDays !== undefined &&
        t < before + 1 - market.intervalSeconds - market.requestedDays * DAY_SECONDS) continue;
    bars.set(t, { t, d, c, h, l });
  }
  return { bars } as const;
}

/** Three reads from the same pool, closed intervals and provider.
 * The price of one quote token is (USD/base) / (quote/base) at that close.
 * Never divide OHLC extrema, which may occur at different instants. */
async function readHistory(
  pool: SolanaPool, step: ReplayMarket["intervalSeconds"], now: number, requestedDays?: number,
): Promise<History> {
  const market = replayMarket(pool, step);
  const fail = (source: HistoryFailure): History => ({ market, source, candles: [] });
  if (requestedDays !== undefined) {
    if (!supportedReplayDays(requestedDays)) return fail("unsupported-period");
    market.requestedDays = requestedDays;
  }
  const timeframe = step === DAY_SECONDS ? "day" : "hour";
  const before = Math.floor(now / 1000 / step) * step - 1;
  market.through = before + 1;
  try {
    const pair = await fetchPoolReplayBars(pool.address, timeframe, "token", before);
    const prices = readBars(pair.json, market, before);
    if (prices.error) return fail(prices.error);
    if (prices.bars.size && !prices.bars.has(before + 1 - step)) return fail("stale-history");
    if (requestedDays === undefined) {
      if (prices.bars.size < 3) return fail("unavailable");
      market.availableSeconds = (prices.bars.size - 1) * step;
    } else if (prices.bars.size < 1 + requestedDays * DAY_SECONDS / step) {
      const span = Math.max(0, prices.bars.size - 1) * step;
      if ([...prices.bars.keys()].some((t, i) => t !== before + 1 - step - span + i * step)) {
        return fail("missing-intervals");
      }
      market.availableSeconds = span;
      return fail("insufficient-history");
    }

    const usd = await fetchPoolReplayBars(pool.address, timeframe, "usd", before);
    if (pair.source !== usd.source) return fail("source-mismatch");
    const marks = readBars(usd.json, market, before);
    if (marks.error) return fail(marks.error);
    if (prices.bars.size !== marks.bars.size) return fail("missing-quote");
    // token=quote reverses the response metadata. Validate it before using
    // its direct USD mark, including for stablecoins. Never assume a $1 peg.
    const quote = await fetchPoolReplayBars(pool.address, timeframe, "usd", before, "quote");
    if (quote.source !== pair.source) return fail("source-mismatch");
    const direct = readBars(quote.json, { ...market, baseMint: market.quoteMint, quoteMint: market.baseMint }, before);
    if (direct.error) return fail(direct.error);
    if (direct.bars.size !== prices.bars.size) return fail("missing-quote");
    const captured = {
      ...market, provider: pair.source, paths: { pair: pair.path, baseUsd: usd.path, quoteUsd: quote.path },
    };
    const candles: HistoricalCandlePoint[] = [];
    for (const bar of prices.bars.values()) {
      const mark = marks.bars.get(bar.t);
      const check = direct.bars.get(bar.t);
      if (!mark || !check) return fail("missing-quote");
      candles.push({ ...bar, quoteUsd: mark.c / bar.c, baseUsd: mark.c, directQuoteUsd: check.c });
    }
    const series = normalizeReplaySeries(candles, captured);
    if (series.error) return fail(series.error);
    return { market: captured, source: pair.source, candles: series.bars };
  } catch (error) {
    return fail(error instanceof Error && error.message === "HTTP 429" ? "rate-limited" : "provider-error");
  }
}

export async function fetchLpReplay(pool: SolanaPool, now = Date.now(), requestedDays?: number): Promise<History> {
  const daily = await readHistory(pool, DAY_SECONDS, now, requestedDays);
  const fitsFourHours = requestedDays !== undefined && requestedDays * DAY_SECONDS <= MAX_REPLAY_DAYS * FOUR_HOURS;
  if (daily.source !== "unavailable" && !(daily.source === "insufficient-history" && fitsFourHours)) return daily;
  const hourly = await readHistory(pool, FOUR_HOURS, now, requestedDays);
  return hourly.source === "insufficient-history" &&
    (daily.market.availableSeconds ?? 0) > (hourly.market.availableSeconds ?? 0) ? daily : hourly;
}
