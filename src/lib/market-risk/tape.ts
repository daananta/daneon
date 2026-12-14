import { z } from "zod";
import type { DataRead, PoolIdentity } from "./observations";
import { amount, time } from "./policy";

const row = z.object({
  id: z.string().min(1),
  attributes: z.object({
    kind: z.enum(["buy", "sell"]), block_timestamp: z.string(), volume_in_usd: z.unknown(),
    from_token_address: z.string(), to_token_address: z.string(),
    tx_from_address: z.string().nullish(), is_anomalous: z.boolean().nullish(),
  }),
});

/** Summarise the returned sample only. Never treat its sell share as a full hour. */
export function sampleTrades(read: DataRead, pool: PoolIdentity, reserve: number | null) {
  const result = z.object({ data: z.array(row).max(300) }).safeParse(read.json);
  if (!result.success || !result.data.data.length) return null;
  let total = 0, sells = 0, flagged = 0, largest = 0, makersKnown = true;
  let flagsKnown = read.source === "coingecko-pro";
  const makers = new Map<string, number>();
  const seen = new Set<string>();
  let first = Infinity, last = 0;
  for (const { id, attributes: a } of result.data.data) {
    const ts = time(a.block_timestamp);
    const usd = amount(a.volume_in_usd);
    const buy = a.kind === "buy";
    if (a.from_token_address !== (buy ? pool.quote : pool.base) ||
        a.to_token_address !== (buy ? pool.base : pool.quote) || seen.has(id) ||
        !Number.isFinite(ts) || ts > read.observedAt + 15_000 || usd === null) return null;
    seen.add(id);
    first = Math.min(ts, first);
    last = Math.max(ts, last);
    if (a.is_anomalous === true) flagged++;
    if (typeof a.is_anomalous !== "boolean") flagsKnown = false;
    if (!a.tx_from_address) makersKnown = false;
    else makers.set(a.tx_from_address, (makers.get(a.tx_from_address) ?? 0) + usd);
    total += usd;
    largest = Math.max(usd, largest);
    if (!buy) sells += usd;
  }
  if (!total || !Number.isFinite(total)) return null;
  return {
    source: read.source, observedAt: read.observedAt, first, last, count: seen.size,
    flagged: flagsKnown ? flagged : null, sellPct: sells / total * 100,
    makerPct: makersKnown ? Math.max(...makers.values()) / total * 100 : null,
    largestPct: reserve && reserve > 0 ? largest / reserve * 100 : null,
  };
}
