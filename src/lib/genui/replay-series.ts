import { z } from "zod";
import type { SolanaPool } from "../types";
import { candleDateLabel, DAY_SEC, FOUR_HOURS_SEC, poolReplayPath } from "../market-risk/closed-candles";

export const DAY_SECONDS = DAY_SEC;
export const FOUR_HOURS = FOUR_HOURS_SEC;
export const MAX_REPLAY_DAYS = 90;
// Same-pool close consistency only. A common USD pricing error can still pass.
export const QUOTE_RELATIVE_TOLERANCE = 1e-6;
export function supportedReplayDays(days: number) {
  return Number.isInteger(days) && days >= 1 && days <= MAX_REPLAY_DAYS;
}

/** The unit of c, h and l is quote tokens per base token for a bound pool.
 * quoteUsd marks each token of the quote inventory at the same close.
 * Legacy, unbound USD-only series have no quoteUsd. */
export interface HistoricalCandlePoint {
  t: number;
  d: string;
  c: number;
  h?: number;
  l?: number;
  quoteUsd?: number;
  /** Retain the original two USD observations to recheck the implied mark after storage. */
  baseUsd?: number;
  directQuoteUsd?: number;
}

const poolIdentity = z.object({
  address: z.string().min(1).max(64),
  baseMint: z.string().min(1).max(64),
  quoteMint: z.string().min(1).max(64),
  baseSymbol: z.string().min(1).max(20),
  quoteSymbol: z.string().min(1).max(20),
  dexId: z.string().min(1).max(80),
});
const replayProvider = z.enum(["coingecko-pro", "geckoterminal-public"]);
export function isReplayProvider(source: unknown): source is z.infer<typeof replayProvider> {
  return replayProvider.safeParse(source).success;
}

export const ReplayMarketSchema = poolIdentity.extend({
  provider: replayProvider.optional(),
  paths: z.object({
    pair: z.string().max(512),
    baseUsd: z.string().max(512),
    quoteUsd: z.string().max(512),
  }).optional(),
  /** First open excluded by before_timestamp, in UTC seconds. */
  through: z.number().int().positive().max(253402300800).optional(),
  intervalSeconds: z.union([z.literal(DAY_SECONDS), z.literal(FOUR_HOURS)]),
  // Only an explicit request pins a duration. The what-if slider is independent.
  requestedDays: z.number().int().min(1).max(MAX_REPLAY_DAYS).optional(),
  // Bind the observed duration on an open-ended request, or explain a shortfall.
  availableSeconds: z.number().int().nonnegative().max(MAX_REPLAY_DAYS * DAY_SECONDS).optional(),
});
export type ReplayMarket = z.infer<typeof ReplayMarketSchema>;

export function replayMarket(pool: SolanaPool, intervalSeconds: ReplayMarket["intervalSeconds"]): ReplayMarket {
  const { address, baseMint, quoteMint, baseSymbol, quoteSymbol, dexId } = pool;
  return { address, baseMint, quoteMint, baseSymbol, quoteSymbol, dexId, intervalSeconds };
}

export function replayCaptureIssue(market: ReplayMarket, source?: string, synthetic?: boolean) {
  if (synthetic || source === "fallback" || source === "synthetic-source") return "synthetic-source";
  if (!isReplayProvider(source) || !market.provider || !market.through) return "unverified-source";
  if (market.provider !== source) return "source-mismatch";
  const { paths, address, through } = market;
  if (market.requestedDays === undefined && market.availableSeconds === undefined) return "period-mismatch";
  if (!/^[a-zA-Z0-9_-]+$/.test(address)) return "pool-mismatch";
  const frame = market.intervalSeconds === DAY_SECONDS ? "day" : "hour";
  if (!paths || paths.pair !== poolReplayPath(address, frame, "token", through - 1) ||
      paths.baseUsd !== poolReplayPath(address, frame, "usd", through - 1) ||
      paths.quoteUsd !== poolReplayPath(address, frame, "usd", through - 1, "quote")) return "unverified-price";
}

export function replayEvidenceIssue(
  market: ReplayMarket, candles: readonly HistoricalCandlePoint[], source?: string, synthetic?: boolean,
) {
  return replayCaptureIssue(market, source, synthetic) ?? normalizeReplaySeries(candles, market).error;
}

export function sameReplayMarket(market: ReplayMarket, candidate: unknown) {
  const parsed = poolIdentity.safeParse(candidate);
  if (!parsed.success) return false;
  const pool = parsed.data;
  return market.address === pool.address && market.dexId === pool.dexId &&
    market.baseMint === pool.baseMint && market.quoteMint === pool.quoteMint &&
    market.baseSymbol === pool.baseSymbol && market.quoteSymbol === pool.quoteSymbol;
}

export type SeriesError = "invalid-candle" | "conflicting-candles" | "missing-intervals" | "missing-quote" | "period-mismatch" | "stale-history" |
  "unverified-price" | "price-mismatch";

function positive(n: number | undefined): n is number {
  return n !== undefined && Number.isFinite(n) && n > 0;
}

export function replayOpen(raw: number, market: ReplayMarket) {
  const t = raw >= 1e12 ? raw / 1000 : raw;
  const d = candleDateLabel(t, market.intervalSeconds);
  return d ? { t, d } : undefined;
}

/** Normalize before computing a single return. Removing a bad row could silently
 * compress the horizon, so malformed bars invalidate this replay. */
export function normalizeReplaySeries(
  raw: readonly HistoricalCandlePoint[],
  market?: ReplayMarket,
): { bars: HistoricalCandlePoint[]; intervalSeconds: number; error?: SeriesError } {
  const invalid = (error: SeriesError) => ({ bars: [], intervalSeconds: 0, error });
  if (!Array.isArray(raw) || (market && !ReplayMarketSchema.safeParse(market).success)) return invalid("invalid-candle");
  const byTime = new Map<number, HistoricalCandlePoint>();
  for (const bar of raw) {
    if (!bar || typeof bar !== "object") return invalid("invalid-candle");
    const open = market ? replayOpen(bar.t, market) : undefined;
    if (market && !open) return invalid("invalid-candle");
    const t = open?.t ?? (bar.t >= 1e12 ? bar.t / 1000 : bar.t);
    if (!Number.isSafeInteger(t) || t < 0 || !positive(bar.c) ||
        (bar.h !== undefined && (!positive(bar.h) || bar.h < bar.c)) ||
        (bar.l !== undefined && (!positive(bar.l) || bar.l > bar.c))) {
      return invalid("invalid-candle");
    }
    if (market ? !positive(bar.quoteUsd) || !positive(bar.c * bar.quoteUsd)
      : bar.quoteUsd !== undefined) {
      return invalid("missing-quote");
    }
    const prior = byTime.get(t);
    if (prior && (bar.c !== prior.c || bar.h !== prior.h || bar.l !== prior.l || bar.quoteUsd !== prior.quoteUsd ||
        bar.baseUsd !== prior.baseUsd || bar.directQuoteUsd !== prior.directQuoteUsd)) {
      return invalid("conflicting-candles");
    }
    if (!prior || (!market && bar.d < prior.d)) byTime.set(t, { ...bar, t, d: open?.d ?? bar.d });
  }
  const bars = [...byTime.values()].sort((a, b) => a.t - b.t);
  // Diagnose conflicting retransmissions before judging either copy's USD mark.
  for (const bar of bars) {
    if (market?.provider || bar.baseUsd !== undefined || bar.directQuoteUsd !== undefined) {
      if (!positive(bar.baseUsd) || !positive(bar.directQuoteUsd)) return invalid("unverified-price");
      const implied = bar.baseUsd / bar.c;
      if (bar.quoteUsd !== implied ||
          Math.abs(implied - bar.directQuoteUsd) / bar.directQuoteUsd > QUOTE_RELATIVE_TOLERANCE) {
        return invalid("price-mismatch");
      }
    }
  }
  const intervalSeconds = market?.intervalSeconds ?? (bars.length > 1 ? bars[1].t - bars[0].t : DAY_SECONDS);
  if ((bars.length > 2 && intervalSeconds > DAY_SECONDS) || bars.some((bar, i) => i > 0 && bar.t - bars[i - 1].t !== intervalSeconds)) {
    return invalid("missing-intervals");
  }
  if (bars.length && market?.through !== undefined && bars[bars.length - 1].t + intervalSeconds !== market.through) {
    return invalid("stale-history");
  }
  const span = market?.requestedDays === undefined ? market?.availableSeconds : market.requestedDays * DAY_SECONDS;
  if (bars.length && span !== undefined && bars[bars.length - 1].t - bars[0].t !== span) {
    return invalid("period-mismatch");
  }
  return { bars, intervalSeconds };
}
