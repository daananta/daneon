import { z } from "zod";
import { activity } from "./trading-activity";
import { amount, fresh, MARKET, time } from "./policy";

export type Origin = "coingecko-pro" | "geckoterminal-public";
export type Observation = { observedAt: number; source: Origin };
export type DataRead = Observation & { json: unknown };
export type PoolIdentity = { address: string; base: string; quote: string };
const relation = z.object({ data: z.object({ id: z.string() }) });
const counts = z.object({ buys: z.unknown(), sells: z.unknown() }).nullish();
const poolSchema = z.object({
  id: z.string(), type: z.literal("pool"),
  attributes: z.object({
    address: z.string(), base_token_price_usd: z.unknown().optional(), reserve_in_usd: z.unknown(), pool_created_at: z.unknown(),
    volume_usd: z.object({ h1: z.unknown(), h6: z.unknown(), h24: z.unknown().optional() }).nullish(),
    transactions: z.object({ h1: counts, h6: counts }).nullish(),
  }),
  relationships: z.object({ base_token: relation, quote_token: relation, dex: relation }),
});
const solanaMint = (id: string) => /^solana_([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(id)?.[1];

export function parsePool(item: unknown, { source, observedAt }: Observation) {
  const result = poolSchema.safeParse(item);
  if (!result.success) return null;
  const { attributes: a, relationships: r, id } = result.data;
  const base = solanaMint(r.base_token.data.id);
  const quote = solanaMint(r.quote_token.data.id);
  if (!base || !quote || base === quote || id !== "solana_" + a.address) return null;
  const flow = activity({
    pool_created_at: a.pool_created_at, volume_usd: a.volume_usd ?? undefined,
    transactions: { h1: a.transactions?.h1 ?? undefined, h6: a.transactions?.h6 ?? undefined },
  }, observedAt);
  return {
    address: a.address, base, quote, source, observedAt, dex: r.dex.data.id,
    reserve: amount(a.reserve_in_usd), activity: flow,
    ...(a.base_token_price_usd != null ? { price: amount(a.base_token_price_usd) } : {}),
    ...(a.volume_usd?.h24 != null ? { volume24h: amount(a.volume_usd.h24) } : {}),
  };
}

export type PoolObservation = NonNullable<ReturnType<typeof parsePool>>;

export function poolsFrom({ json, source, observedAt }: DataRead, requested: readonly string[]) {
  const raw = z.object({ data: z.array(z.unknown()) }).safeParse(json);
  if (!raw.success) throw new Error("Missing market data");
  const pools = raw.data.data.map(item => parsePool(item, { source, observedAt }))
    .filter((p): p is PoolObservation => !!p && requested.includes(p.address));
  return pools.filter(p => pools.filter(other => other.address === p.address).length === 1);
}

export function holderShare({ json, source, observedAt }: DataRead, mint: string) {
  const info = z.object({ data: z.object({ attributes: z.object({
    address: z.literal(mint), holders: z.object({
      last_updated: z.string(), distribution_percentage: z.object({
        top_10: z.unknown(), "11_20": z.unknown().optional(), "21_40": z.unknown().optional(),
      }),
    }),
  }) }) }).safeParse(json);
  if (!info.success) return null;
  const holders = info.data.data.attributes.holders;
  const top10 = amount(holders.distribution_percentage.top_10);
  const nextTen = amount(holders.distribution_percentage["11_20"]);
  const nextTwenty = amount(holders.distribution_percentage["21_40"]);
  const top40 = top10 !== null && nextTen !== null && nextTwenty !== null ? top10 + nextTen + nextTwenty : null;
  const updatedAt = time(holders.last_updated);
  return top10 !== null && top10 <= 100 && fresh(updatedAt, observedAt, MARKET.holderAgeMs)
    ? { top10, ...(top40 !== null && top40 <= 100 ? { top40 } : {}), updatedAt, source, observedAt } : null;
}

export function tokenQuality({ json, source, observedAt }: DataRead, mint: string) {
  const info = z.object({ data: z.object({ attributes: z.object({
    address: z.literal(mint), gt_score: z.unknown().optional(), is_honeypot: z.unknown().optional(),
  }) }) }).safeParse(json);
  if (!info.success) return null;
  const attributes = info.data.data.attributes;
  const score = amount(attributes.gt_score);
  // CoinGecko can return the string "unknown" independently of a valid GT score.
  const flag = attributes.is_honeypot;
  const status = typeof flag === "string" ? flag.trim().toLowerCase() : "";
  const honeypot = typeof flag === "boolean" ? flag :
    status === "true" || status === "yes" ? true : status === "false" || status === "no" ? false : null;
  return { score: score !== null && score <= 100 ? score : null, honeypot, observedAt, source };
}
