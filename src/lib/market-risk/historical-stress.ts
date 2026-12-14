import { z } from "zod";
import type { DataRead, PoolIdentity } from "./observations";
import { amount, time, fresh, MARKET } from "./policy";

/** Only adjacent completed UTC bars produce a return. Report missing pairs explicitly. */
export function priceStress(read: DataRead, pool: PoolIdentity, frame: "hour" | "day") {
  const token = (address: string) => z.object({ address: z.literal(address) });
  const shape = z.object({
    meta: z.object({ base: token(pool.base), quote: token(pool.quote) }),
    data: z.object({ attributes: z.object({ ohlcv_list: z.array(z.array(z.unknown())) }) }),
  }).safeParse(read.json);
  if (!shape.success) return null;
  const step = frame === "hour" ? 3600 : 86400;
  const count = frame === "hour" ? 168 : 30;
  const boundary = Math.floor(read.observedAt / 1000 / step) * step;
  const closes = new Map<number, number>();
  for (const bar of shape.data.data.attributes.ohlcv_list) {
    const at = amount(bar[0]), close = amount(bar[4]);
    if (at === null || at % step || at > boundary) return null;
    if (at === boundary || at < boundary - (count + 1) * step) continue;
    if (!close || closes.has(at)) return null;
    closes.set(at, close);
  }
  const changes: number[] = [];
  for (let i = count; i > 0; --i) {
    const current = boundary - i * step;
    const before = closes.get(current - step), after = closes.get(current);
    if (before === undefined || after === undefined) continue;
    const change = (after / before - 1) * 100;
    if (!Number.isFinite(change)) return null;
    changes.push(change);
  }
  // Require a current end point and at least 90% coverage. Never present partial extrema as a complete window.
  if (!closes.has(boundary - step) || changes.length < Math.ceil(count * 0.9)) return null;
  changes.sort((a, b) => a - b);
  return { through: boundary * 1000, count, observed: changes.length,
    worst: changes[0], p05: changes[Math.ceil(changes.length * 0.05) - 1],
    source: read.source, observedAt: read.observedAt };
}

export function holderTrend(read: DataRead, mint: string) {
  const shape = z.object({
    meta: z.object({ token: z.object({ address: z.literal(mint) }) }),
    data: z.object({ attributes: z.object({
      token_holders_list: z.array(z.tuple([z.string(), z.number().int().nonnegative()])),
    }) }),
  }).safeParse(read.json);
  if (!shape.success) return null;
  const points = shape.data.data.attributes.token_holders_list.map(([date, count]) => ({ at: time(date), count }));
  points.sort((a, b) => a.at - b.at);
  const start = points[0], end = points.at(-1);
  if (!start || !end || points.some((p, i) => !Number.isFinite(p.at) || (i > 0 && p.at === points[i - 1].at)) ||
      !fresh(end.at, read.observedAt, MARKET.holderAgeMs) || end.at - start.at < 3600_000) return null;
  return { start, end, observedAt: read.observedAt };
}

export function largestHolder(read: DataRead, mint: string) {
  const data = z.object({ data: z.object({
    id: z.literal("solana_" + mint), attributes: z.object({ last_updated_at: z.string(),
      holders: z.array(z.object({ rank: z.number(), percentage: z.unknown() })) }),
  }) }).safeParse(read.json);
  if (!data.success) return null;
  const a = data.data.data.attributes, updatedAt = time(a.last_updated_at);
  const first = a.holders.filter(h => h.rank === 1);
  const pct = first.length === 1 ? amount(first[0].percentage) : null;
  return pct !== null && pct <= 100 && fresh(updatedAt, read.observedAt, MARKET.holderAgeMs)
    ? { pct, updatedAt } : null;
}
