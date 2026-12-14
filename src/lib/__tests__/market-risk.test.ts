import { describe, expect, it } from "vitest";
import { compareCosts } from "@/lib/order-size-comparison";
import { evaluateMarket } from "@/lib/market-risk/evaluate";
import { activity } from "@/lib/market-risk/trading-activity";
import { topTenShare } from "@/lib/market-risk/policy";
import { holderShare, type DataRead } from "@/lib/market-risk/observations";
import { liquidityPage, supportsEvents, type PoolEvidence } from "@/lib/market-risk/liquidity-flow";
import { sampleTrades } from "@/lib/market-risk/tape";
import { priceStress, holderTrend } from "@/lib/market-risk/historical-stress";
import { USDC_MINT } from "../solana-onchain";
import { matchRoute, routeKeys, sellExposure, type Hop } from "@/lib/market-risk/route-exposure";
import { orders, pool as selected } from "./fixtures/punch-order-sizes.json";

const now = Date.parse("2026-12-12T11:30:00Z");
const date = (hours: number) => new Date(now - hours * 3600000).toISOString();
const input = (json: unknown): DataRead => ({ source: "coingecko-pro", observedAt: now, json });
const windows = { pool_created_at: date(30), volume_usd: { h1: "500", h6: "5500" },
  transactions: { h1: { buys: 10, sells: 20 }, h6: { buys: 80, sells: 100 } } };
const id = { address: selected.address, base: selected.baseMint, quote: selected.quoteMint };
const pool: PoolEvidence = {
  ...id, dex: "pumpswap", reserve: 10_000, activity: activity(windows, now),
  source: "coingecko-pro", observedAt: now, liquidity: null,
};
const legs = orders.map(({ entry, exit }) => ({ entry, exit }));
const events = (data: unknown[], cursor: string | null = null) => input({ data, meta: { next_cursor: cursor } });
const event = (kind: string, usd: number, hours: number) => ({
  id: kind + hours, attributes: {
    block_timestamp: date(hours), tx_hash: "one-tx", base_token_address: id.base,
    quote_token_address: id.quote, volume_in_usd: String(usd), kind,
  },
});

describe("CoinGecko market evidence", () => {
  it("compares non-overlapping volumes and separates counts from USD value", () => {
    const a = activity(windows, now);
    expect(a).toMatchObject({ hourly: 500, baseline: 1000, changePct: -50 });
    expect(a.sellPct).toBeCloseTo(200 / 3);
    expect(activity({ ...windows, volume_usd: { h1: "0", h6: "5000" } }, now).changePct).toBe(-100);
  });

  it("does not replace missing, young, inconsistent or illiquid history with zero", () => {
    for (const volume_usd of [{ h6: "5500" }, { h1: "", h6: 5500 }, { h1: 20, h6: 10 }, { h1: 0, h6: 0 }]) {
      expect(activity({ ...windows, volume_usd }, now).changePct).toBeNull();
    }
    expect(activity({ ...windows, pool_created_at: date(5) }, now).changePct).toBeNull();
    expect(activity({ ...windows, transactions: { ...windows.transactions, h6: { buys: 10, sells: 21 } } }, now).changePct).toBeNull();
    expect(activity({}, now).sellPct).toBeNull();
  });

  it("distinguishes withdrawals, price changes, and observed zero flows", () => {
    const data = [event("remove", 1600, 0.25), event("add", 600, 0.5), event("add", 250, 2)];
    const lp = liquidityPage(events(data), pool);
    expect(lp?.hour).toMatchObject({ net: -1000, outflowPct: 10, largest: { usd: 1600 } });
    expect(lp?.day?.net).toBe(-750);
    expect(liquidityPage(events([]), pool)?.day?.net).toBe(0);
    expect(liquidityPage(events(data, "more"), pool)?.day).toBeNull();
    expect(liquidityPage(events(data, "more"), pool)?.hour?.net).toBe(-1000);
    expect(liquidityPage(events([data[0], data[0]]), pool)).toBeNull();
    expect(liquidityPage(events(data), { ...pool, base: "other" })).toBeNull();
    expect(liquidityPage(events([event("remove", 99, -1)]), pool)).toBeNull();
    expect(supportsEvents("meteora")).toBe(false);
    expect(supportsEvents("meteora-damm-v2")).toBe(true);
  });

  it("counts anomalous trades and volume only for a verified, correctly oriented sample", () => {
    const sell = { id: "s", attributes: { kind: "sell", from_token_address: id.base, to_token_address: id.quote,
      is_anomalous: true, tx_from_address: "one", block_timestamp: date(0.1), volume_in_usd: "300" } };
    const buy = { id: "b", attributes: { ...sell.attributes, kind: "buy", tx_from_address: "two",
      is_anomalous: false, from_token_address: id.quote, to_token_address: id.base, volume_in_usd: "100" } };
    const read = input({ data: [buy, sell] });
    expect(sampleTrades(read, id, 10000)).toMatchObject({ sellPct: 75, flagged: 1, count: 2, largestPct: 3, makerPct: 75 });
    expect(sampleTrades({ ...read, source: "geckoterminal-public" }, id, 10000)?.flagged).toBeNull();
    expect(sampleTrades(input({ data: [buy, buy] }), id, 10000)).toBeNull();
    expect(sampleTrades(read, { ...id, quote: "other" }, 10000)).toBeNull();
    expect(sampleTrades(input({ data: [] }), id, 10000)).toBeNull();
  });

  it("rejects stale, mismatched or impossible holder percentages", () => {
    const read = (top: string, age = 0) => input({ data: { attributes: { address: id.base,
      holders: { last_updated: date(age), distribution_percentage: { top_10: top } } } } });
    expect(holderShare(read("39.9999"), id.base)?.top10).toBe(39.9999);
    expect(holderShare(read("42"), "wrong")).toBeNull();
    expect(holderShare(read("42", 24), id.base)).toBeNull();
    for (const invalid of ["", "-3", "100.1", "Infinity"]) expect(holderShare(read(invalid), id.base)).toBeNull();
    const chart = input({ meta: { token: { address: id.base } },
      data: { attributes: { token_holders_list: [[date(0), 2], [date(36), 6]] } } });
    expect(holderTrend(chart, id.base)).toMatchObject({ start: { count: 6 }, end: { count: 2 } });
    expect(holderTrend(chart, id.quote)).toBeNull();
  });

  it("keeps the 0.30% price within a 0.60% budget while a token alert persists at both sizes", () => {
    const costs = [1, 2].map(n => ({ amountRaw: String(n * 1000), exit: { returnedRaw: String(n * 997), changePct: -0.3 } }));
    expect(compareCosts(costs, 60).within).toBe(2);
    const selected = { pool, tape: null, holders: { source: pool.source, top10: 40, observedAt: now, updatedAt: now } };
    const report = evaluateMarket(id, legs.slice(0, 2), selected, [], now);
    expect(report.sizes.map(s => s.lead?.kind)).toEqual(["top10", "top10"]);
    expect(report.common.map(w => w.kind)).toEqual(["top10", "fading"]);
    expect(evaluateMarket(id, legs, selected, [], now + 120000).common).toEqual([]);
    expect(evaluateMarket({ ...id, address: "next" }, legs, selected, [], now).holders).toBeNull();
  });

  it("does not assign a Top 10 percentage to duplicate, missing or unranked accounts", () => {
    const ten = Array.from({ length: 10 }, (_, i) => ({ rank: i + 1, address: String(i), percentage: 4 }));
    expect(topTenShare(ten)).toBe(40);
    expect(topTenShare(ten.slice(1))).toBeNull();
    for (const field of [{ rank: null }, { rank: 2 }, { percentage: null },
      { percentage: -1 }, { percentage: 90 }, { address: "1" }]) {
      expect(topTenShare([{ ...ten[0], ...field }, ...ten.slice(1)])).toBeNull();
    }
  });

  it("isolates malformed route keys so the other pools still get checked", () => {
    const hop = orders[0].exit.routePlan[0];
    const entry = { routePlan: [hop, { ...hop, ammKey: "z".repeat(44) }, { ...hop, ammKey: " " + hop.ammKey }] };
    expect(routeKeys([{ entry, exit: null }], id.address, id.base)).toEqual([hop.ammKey]);
  });

  it("keeps simultaneous withdrawal, trading and sell pressure visible at the boundaries", () => {
    const activity = { ...pool.activity, buys: 9, sells: 21, sellPct: 70 };
    const liquidity = liquidityPage(events([event("remove", 1000, 0.3)]), pool);
    const tape = { source: pool.source, first: now - 90_000, last: now, count: 30, flagged: 0, observedAt: now,
      sellPct: 20, makerPct: 50, largestPct: 0.5 };
    const evidence = { pool: { ...pool, activity, liquidity }, tape, holders: null };
    const result = evaluateMarket(id, legs, evidence, [], now);
    expect(result.common.map(s => s.kind)).toEqual(["outflow", "maker", "sells", "fading"]);
    expect(result.common[0]).toMatchObject({ value: 10, hours: 1 });
    const expired = { ...evidence, pool: { ...evidence.pool, liquidity: { ...liquidity!, observedAt: now - 120000 } },
      tape: { ...tape, last: now - 3600000, first: now - 3610000 } };
    expect(evaluateMarket(id, legs, expired, [], now).common.map(s => s.kind)).toEqual(["sells", "fading"]);
    const thin = { ...evidence, pool: { ...pool, activity: { ...activity, buys: 8 } }, tape: { ...tape, count: 29 } };
    expect(evaluateMarket(id, legs, thin, [], now).common.map(s => s.kind)).toEqual(["fading"]);
  });

  it("matches the recorded buy and sell independently, preserving coverage gaps", () => {
    const other = { ...pool, address: orders[0].exit.routePlan[0].ammKey, dex: "meteora" };
    const evidence = { pool, holders: null, tape: null };
    const report = evaluateMarket(id, legs, evidence, [other], now);
    expect(report.sizes.map(s => s.exitSignal?.pool)).toEqual([other.address, other.address, other.address]);
    expect(report.sizes.map(s => s.entrySignal?.pool)).toEqual([other.address, other.address, id.address]);
    expect(report.sizes[0]).toMatchObject({ matched: 2, total: 5, partial: true });
    // The selected PumpSwap pool is read separately. Two BisonFi accounts share a label.
    const keys = routeKeys(legs, id.address, id.base);
    expect(keys).toHaveLength(5);
    expect(keys).not.toContain(id.address);
    expect(keys).toContain(orders[0].exit.routePlan[1].ammKey);
    expect(keys).toContain(orders[1].entry.routePlan[0].ammKey);
    const hops = orders[0].exit.routePlan;
    expect(matchRoute(hops, [{ ...other, quote: "wrong" }], now)[0].pool).toBeNull();
    expect(matchRoute(hops, [other], now - 1)[0].pool).toBeNull();
    expect(matchRoute(hops, [other], now + 120000)[0].pool).toBeNull();
    expect(evaluateMarket(id, legs, evidence, [], now).sizes[0].exitSignal).toBeNull();
  });

  it("does not bridge missing bars or include the unfinished candle in price scenarios", () => {
    const end = Math.floor(now / 3600000) * 3600;
    const data = Array.from({ length: 170 }, (_, i) => [end - i * 3600, 1, 1, 1, i === 0 ? 1 : i <= 10 ? 50 : 100, 1]);
    const bars = (list: number[][]) => input({ meta: { base: { address: id.base }, quote: { address: id.quote } },
      data: { attributes: { ohlcv_list: list } } });
    expect(priceStress(bars(data), id, "hour")).toMatchObject({ worst: -50, p05: 0, observed: 168 });
    expect(priceStress(bars(data.filter((_, i) => i !== 10)), id, "hour")).toMatchObject({ worst: 0, observed: 166 });
    expect(priceStress(bars(data.slice(0, 130)), id, "hour")).toBeNull();
    expect(priceStress(bars(data.slice(2)), id, "hour")).toBeNull();
    expect(priceStress(bars([...data, data[2]]), id, "hour")).toBeNull();
    expect(priceStress(bars(data), { ...id, base: "wrong" }, "hour")).toBeNull();
  });
});

describe("exit TVL by routed pool", () => {
  const hop = (key: string, inputMint: string, outputMint: string, inAmount: string, outAmount: string) => ({
    ammKey: key, inputMint, outputMint, inAmount, outAmount, dexLabel: key,
  });
  function review(hops: Hop[], reserves: Record<string, number>, raw = "1000", returned = "99000000") {
    const pools = hops.flatMap(h => reserves[h.ammKey] ? [{ ...pool, address: h.ammKey,
      base: h.inputMint, quote: h.outputMint, reserve: reserves[h.ammKey] }] : []);
    return sellExposure({ entry: { inputMint: USDC_MINT, outputMint: "PUNCH", inAmount: "100000000",
      outAmount: raw, routePlan: [] }, exit: { routePlan: hops, returnedRaw: returned } },
      matchRoute(hops, [...pools, pool], now));
  }
  it("tracks a real PUNCH sell independently of the chart, retaining partial coverage", () => {
    const hops = [hop("Meteora", "PUNCH", "SOL", "43302624405", "1732786412"),
      hop("Pancake", "SOL", USDC_MINT, "1732786412", "99341666")];
    const result = review(hops, { Meteora: 63560.5167, Pancake: 21800 }, "43302624405", "99341666")!;
    expect(result.complete).toBe(true);
    expect(result.peak?.venue).toBe("Pancake");
    expect(result.pools[1].pct.toNumber()).toBeCloseTo(0.15733037614, 9);
    expect(review(hops, { Meteora: 63560.5167 }, "43302624405", "99341666")?.complete).toBe(false);
    expect(review(hops, {}, "43302624405", "99341665")).toBeNull();
  });
  it("splits at the actual junction, merges branches and groups repeated pools", () => {
    const hops = [hop("D", "SOL", USDC_MINT, "50", "49500000"),
      hop("A", "PUNCH", "SOL", "100", "15"), hop("A", "PUNCH", "SOL", "200", "25"),
      hop("B", "PUNCH", "SOL", "700", "60"), hop("C", "SOL", USDC_MINT, "50", "49500000")];
    const r = review(hops, { A: 100, B: 1000, C: 2000, D: 2000 })!;
    expect(r.pools.map(p => p.notionalUsd.toNumber())).toEqual([30, 70, 50, 50]);
    expect(r.peak?.pct.toNumber()).toBe(30);
    expect(review(hops.slice(1), {})).toBeNull();
    expect(review([{ ...hops[0], inAmount: undefined }, ...hops.slice(1)], {})).toBeNull();
    expect(review([...hops, hop("X", "ABC", "DEF", "1", "1")], {})).toBeNull();
  });
});
