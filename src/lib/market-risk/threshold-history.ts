import { boundary, closedCandles, DAY_SEC } from "./closed-candles";
import type { DataRead, PoolIdentity } from "./observations";

export { DAY_SEC };
export const WINDOW_DAYS = 90;
export type DailyBar = { time: number; low: number; high: number; close: number };

/** The first close is a potential return denominator, never an extra test day. */
export function dailyWindow(read: DataRead, pool: PoolIdentity) {
  const through = boundary(read.observedAt, DAY_SEC);
  const parsed = closedCandles(read.json, { baseMint: pool.base, quoteMint: pool.quote,
    through, step: DAY_SEC, rejectDuplicates: true });
  if (parsed.error) return null;
  const byTime = new Map<number, DailyBar>();
  for (const { timestamp: time, low, high, close } of parsed.candles) {
    byTime.set(time, { time, low, high, close });
  }
  const bars: DailyBar[] = [];
  const logs: number[] = [];
  for (let i = WINDOW_DAYS; i > 0; --i) {
    const time = through - i * DAY_SEC;
    const bar = byTime.get(time);
    if (!bar) continue;
    bars.push(bar);
    const prev = byTime.get(time - DAY_SEC);
    if (prev) logs.push(Math.log(bar.close) - Math.log(prev.close));
  }
  if (!bars.length || bars.at(-1)?.time !== through - DAY_SEC) return null;
  let sigma: number | null = null;
  if (logs.length >= 14) {
    const mean = logs.reduce((a, b) => a + b, 0) / logs.length;
    const variance = logs.reduce((sum, x) => sum + (x - mean) ** 2, 0) / (logs.length - 1);
    sigma = Math.sqrt(variance * 365) * 100;
  }
  return { source: read.source, observedAt: read.observedAt, through, bars, pairs: logs.length, sigma };
}

export function touchCount(bars: DailyBar[], threshold: number, side: "down" | "up") {
  if (!bars.length || !Number.isFinite(threshold) || threshold <= 0) return null;
  return bars.filter(b => side === "down" ? b.low <= threshold : b.high >= threshold).length;
}
