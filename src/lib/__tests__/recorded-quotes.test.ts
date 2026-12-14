import { afterEach, expect, it, vi } from "vitest";
import { compareCosts, poolTurnover, withinCostLimit } from "@/lib/order-size-comparison";
import { formatQuoteDelta, quoteChangeMath } from "@/lib/quote-display";
import { compareOrderSizes } from "@/lib/round-trip-quotes";
import { USDC_MINT } from "@/lib/solana-onchain";
import Decimal from "decimal.js";
import { exitReview, reviewSizeChoice } from "@/lib/market-risk/exit-review";
import { evaluateMarket } from "@/lib/market-risk/evaluate";
import type { SelectedEvidence } from "@/lib/market-risk/provider";
import type { PoolEvidence } from "@/lib/market-risk/liquidity-flow";
import { matchesExactIn } from "@/lib/swap-intent";
import { orders, pool } from "./fixtures/punch-order-sizes.json";
import capture from "../replay/punch-market.json";

afterEach(() => vi.unstubAllGlobals());

it("shows exact integer quote arithmetic and marks repeating decimals", () => {
  expect(quoteChangeMath("50000000", "48368803")).toBe("(48368803 / 50000000 − 1) × 100 = -3.262394%");
  expect(quoteChangeMath("3", "2")).toContain("≈ -33.33333333%");
  expect(quoteChangeMath("0", "1")).toBe("—");
});

async function replay(orders: typeof capture.orders) {
  // Match by mint and exact input regardless of request order.
  const quotes = orders.flatMap(({ entry, exit }) => [entry, exit]);
  const observed = vi.fn(async (url: string) => {
    const { searchParams: q } = new URL(url, "http://localhost");
    const quote = quotes.find(leg =>
      leg.inputMint === q.get("inputMint") && leg.outputMint === q.get("outputMint") &&
      leg.inAmount === q.get("amountRaw") && String(leg.slippageBps) === q.get("slippageBps"),
    );
    if (!quote) throw new Error("No matching recorded leg");
    // Replay the captured amounts as a fresh HTTP response on the test clock.
    const observedAt = Date.now();
    return Response.json({ quote: { ...quote, network: "solana", observedAt, inputDecimals: 6 },
      fetchedAt: new Date(observedAt).toISOString() });
  });
  vi.stubGlobal("fetch", observed);
  const { rows } = await compareOrderSizes({
    intent: { inputMint: USDC_MINT, outputMint: pool.baseMint, amountRaw: "200000000", slippageBps: 50 },
    baseDecimals: 6, quoteDecimals: 6, minimumRaw: "1000000",
  }, new AbortController().signal);

  expect(observed).toHaveBeenCalledTimes(6);
  return rows;
}

it("reproduces both limits from the earlier 11:10 UTC comparison", async () => {
  const rows = await replay(orders);
  expect(poolTurnover(pool.volume24hUsd, pool.liquidityUsd)).toBeCloseTo(20.3, 1);
  expect(rows.map(({ amountRaw, entry, exit }) => [
    amountRaw, entry?.outAmount, exit?.returnedRaw, exit?.deltaRaw,
    entry?.contextSlot, exit?.slot, exit && formatQuoteDelta(exit.changePct),
  ])).toEqual([
    ["50000000", "19317703411", "49721632", "-278368", 480583393, 480583393, "−0.56%"],
    ["100000000", "38597819823", "99283637", "-716363", 480583393, 480583393, "−0.72%"],
    ["200000000", "77134342904", "198108870", "-1891130", 480583393, 480583393, "−0.95%"],
  ]);
  expect(compareCosts(rows, 75).series.map(cost => cost?.fits)).toEqual([true, true, false]);
  expect(compareCosts(rows, 60).series.map(cost => cost?.fits)).toEqual([true, false, false]);
});

it("reproduces the 11:51 UTC recording including route coverage and the refreshed ticket", async () => {
  const rows = await replay(capture.orders);
  expect(rows.map(row => [row.amountRaw, row.entry?.outAmount, row.exit?.returnedRaw, row.exit?.deltaRaw])).toEqual([
    ["50000000", "18862954127", "49893060", "-106940"],
    ["100000000", "37690889980", "99665415", "-334585"],
    ["200000000", "75226830981", "198808752", "-1191248"],
  ]);
  expect(compareCosts(rows, 60).within).toBe(3);
  expect(rows.map(row => formatQuoteDelta(row.exit!.changePct))).toEqual(["−0.21%", "−0.33%", "−0.60%"]);

  const id = { address: pool.address, base: pool.baseMint, quote: pool.quoteMint };
  const report = evaluateMarket(id, rows, capture.selected as SelectedEvidence,
    capture.routes as PoolEvidence[], Date.parse(capture.asOf));
  expect(report.sizes.map(s => [s.matched, s.total, s.partial])).toEqual([[3, 4, true], [2, 4, true], [2, 4, true]]);
  expect(report.common.map(s => s.kind)).toEqual(["flagged", "fading"]);
  expect(report.tape).toMatchObject({ count: 300, flagged: 3 });
  expect(report.holders?.top10).toBe(16.761);
  expect(report.pool?.liquidity?.day?.removed).toBe(0);
  const { hourly, baseline } = report.pool!.activity;
  const change = (hourly! / baseline! - 1) * 100;
  expect(change).toBeCloseTo(-54.75, 2);
  expect(report.sizes[0].exitSignal).toEqual({ kind: "fading", value: change, pool: id.address });
  expect(report.sizes[0].exit[1].pool).toBeNull();
  expect(capture.history.hour).toMatchObject({ count: 168, observed: 164 });
  expect(200 * capture.history.hour.worst / 100).toBeCloseTo(-48.84, 2);

  const { entry, exit } = capture.refreshed;
  const intent = { inputMint: USDC_MINT, outputMint: id.base, amountRaw: rows[0].amountRaw, slippageBps: 50 };
  expect(matchesExactIn(entry, intent)).toBe(true);
  expect(matchesExactIn(exit, { inputMint: id.base, outputMint: USDC_MINT,
    amountRaw: entry.outAmount, slippageBps: 50 })).toBe(true);
  expect(Math.round((Date.parse(exit.fetchedAt) - Date.parse(capture.orders[0].exit.fetchedAt)) / 1000)).toBe(22);
  expect(exit.outAmount).toBe("49669849");
  expect(withinCostLimit(entry.inAmount, exit.outAmount, 60)).toBe(false);
});

it("selects only quoted exit sizes with exact cost and TVL bounds", async () => {
  const rows = await replay(capture.orders);
  const now = Date.parse(capture.asOf);
  const snapshot = { rows, startedAt: now, timedOut: false, rateLimitedUntil: 0 };
  const compare = (tvl: number | null, cap: number | null, cost = 60) =>
    exitReview(snapshot, now, cost, cap, tvl == null ? null : rows.map(row => {
      const notionalUsd = new Decimal(row.amountRaw).div(1e6);
      const peak = { address: pool.address, venue: "PumpSwap", tvl, notionalUsd, pct: notionalUsd.mul(100).div(tvl) };
      return { complete: true, peak, pools: [peak] };
    }), true);
  expect(compare(null, null)).toMatchObject({ priced: 3, eligible: [true, true, true], best: 2 });
  expect(compare(100_000, 10)).toMatchObject({ best: 1, eligible: [true, true, false] });
  expect(compare(99_999.9999, 10)?.best).toBe(0);
  expect(compare(100_000, 10, 20)?.best).toBe(-1);
  expect(compare(null, 10)).toBeNull();
  const partial = rows.map(() => ({ complete: false, pools: [], peak: null }));
  expect(exitReview(snapshot, now, 60, 10, partial, true)).toMatchObject({ best: -1, unknown: 3 });
  expect(exitReview(snapshot, now, 60, null, partial, true)).toMatchObject({ best: 2, unknown: 0 });
  expect(exitReview(snapshot, now, 60, 10, [], false)).toBeNull();
  expect(exitReview(snapshot, now + 31_000, 60, null, null, true)).toBeNull();
  expect(exitReview({ ...snapshot, rows: rows.map(r => ({ ...r, exit: null })) }, now, 60, null, null, true))
    .toMatchObject({ priced: 0, best: -1 });
});

it("rechecks the chosen amount against the original budget when the ticket moves", () => {
  const { entry, exit } = capture.orders[0];
  const intent = { inputMint: entry.inputMint, outputMint: entry.outputMint, amountRaw: entry.inAmount, slippageBps: 50 };
  const choice = { intent, returnedRaw: exit.outAmount, costBps: 60, capBps: 20 };
  expect(reviewSizeChoice(choice, intent, capture.refreshed.exit.outAmount, null))
    .toEqual({ before: true, now: false, tvl: "unknown" });
  expect(reviewSizeChoice(choice, intent, exit.outAmount, null))
    .toEqual({ before: true, now: true, tvl: "unknown" });
  expect(reviewSizeChoice(choice, intent, null, null)).toEqual({ before: true, now: null, tvl: "unknown" });
  for (const change of [{ inputMint: "other" }, { outputMint: "other" }, { slippageBps: 51 }, { amountRaw: "1" }]) {
    expect(reviewSizeChoice(choice, { ...intent, ...change }, exit.outAmount, null)).toBeNull();
  }
});
