import { z } from "zod";
import { amount, time } from "./policy";
import type { DataRead, PoolObservation } from "./observations";

const pageSchema = z.object({
  data: z.array(z.object({
    id: z.string().min(1),
    attributes: z.object({
      kind: z.enum(["add", "remove"]), block_timestamp: z.string(), volume_in_usd: z.unknown(),
      base_token_address: z.string(), quote_token_address: z.string(), tx_hash: z.string().min(1),
    }),
  })),
  meta: z.object({ next_cursor: z.string().min(1).nullable() }),
});

export function supportsEvents(dex: string) {
  return dex === "pumpswap" || dex === "meteora-damm-v2";
}

/** A truncated page is evidence of individual events, not a net flow for a window. */
export function liquidityPage(read: DataRead, pool: PoolObservation) {
  const page = pageSchema.safeParse(read.json);
  if (!page.success || read.source !== "coingecko-pro") return null;
  const events: { at: number; kind: "add" | "remove"; usd: number; tx: string }[] = [];
  const cursor = page.data.meta.next_cursor;
  const seen = new Set<string>();
  let oldest = read.observedAt + 15_000;
  for (const { id, attributes: a } of page.data.data) {
    const at = time(a.block_timestamp);
    const usd = amount(a.volume_in_usd);
    if (a.base_token_address !== pool.base || a.quote_token_address !== pool.quote ||
        !Number.isFinite(at) || at > oldest || usd === null || seen.has(id)) return null;
    seen.add(id);
    oldest = at;
    events.push({ at, kind: a.kind, usd, tx: a.tx_hash });
  }
  function window(hours: number) {
    const since = read.observedAt - hours * 3_600_000;
    if (cursor && oldest > since) return null;
    let added = 0, removed = 0;
    let largest: { usd: number; tx: string } | null = null;
    for (const event of events) {
      if (event.at <= since) continue;
      if (event.kind === "add") added += event.usd;
      else {
        removed += event.usd;
        if (!largest || event.usd > largest.usd) largest = { usd: event.usd, tx: event.tx };
      }
    }
    const net = added - removed;
    if (!Number.isFinite(net)) return null;
    const share = pool.reserve && pool.reserve > 0 ? -net / pool.reserve * 100 : null;
    return { added, removed, net, largest, outflowPct: share !== null && Number.isFinite(share) ? share : null };
  }
  return { hour: window(1), day: window(24), observedAt: read.observedAt };
}

type WithEstimate = Omit<PoolEvidence, "estimate" | "source" | "reserve"> &
  Pick<import("./bison-reserves").BisonEstimate, "estimate" | "source" | "reserve">;
export type RoutePoolEvidence = PoolEvidence | WithEstimate;
export type PoolEvidence = PoolObservation & {
  estimate?: never;
  liquidity: ReturnType<typeof liquidityPage>;
  tape?: ReturnType<typeof import("./tape").sampleTrades>;
};
