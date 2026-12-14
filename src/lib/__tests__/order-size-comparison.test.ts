import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { compareCosts, comparisonIsCurrent, comparisonSizes, costLimitBps, poolTurnover, withinCostLimit } from "@/lib/order-size-comparison";
import { formatQuoteDelta } from "@/lib/quote-display";
import { compareOrderSizes, type ComparisonRequest } from "@/lib/round-trip-quotes";

describe("Order sizes and round-trip cost", () => {
  it("skips zero, duplicates, invalid quantities and sizes under the Demo minimum", () => {
    expect(comparisonSizes("7")).toEqual(["1", "3", "7"]);
    expect(comparisonSizes("2")).toEqual(["1", "2"]);
    expect(comparisonSizes("1")).toEqual(["1"]);
    expect(comparisonSizes("3000000", "1000000")).toEqual(["1500000", "3000000"]);
    for (const raw of ["0", "-1", "1.1", "1e9", "18446744073709551616"]) {
      expect(comparisonSizes(raw)).toEqual([]);
    }
  });

  it("allows a zero budget and decimal commas, rejects implicit rounding", () => {
    expect(costLimitBps("0")).toBe(0);
    expect(costLimitBps("0,75")).toBe(75);
    expect(costLimitBps("0.5")).toBe(50);
    expect(costLimitBps("100.00")).toBe(10_000);
    for (const input of ["", "-1", "1.", "1.005", "100.01", "1e1", "0.75%"]) {
      expect(costLimitBps(input)).toBeNull();
    }
    expect(withinCostLimit("100", "99", null)).toBeNull();
    expect(withinCostLimit("100", "0", 100)).toBeNull();
    expect(withinCostLimit("100", "101", 0)).toBe(true);
  });

  it("tests the inclusive boundary in atoms even beyond Number.MAX_SAFE_INTEGER", () => {
    fc.assert(fc.property(
      fc.bigInt({ min: BigInt(2), max: BigInt("1844674407370955") }),
      fc.integer({ min: 0, max: 9999 }),
      (n, limit) => {
        const amount = String(n * BigInt(10_000));
        const minimum = n * BigInt(10_000 - limit);
        expect(withinCostLimit(amount, String(minimum), limit)).toBe(true);
        expect(withinCostLimit(amount, String(minimum - BigInt(1)), limit)).toBe(false);
      },
    ));
  });

  it("does not display a loss over budget as equal to the limit", () => {
    expect(withinCostLimit("100000000", "99249999", 75)).toBe(false);
    expect(formatQuoteDelta(-0.750001, 75)).toBe("−0.750001%");
    expect(formatQuoteDelta(-0.7500000001, 75)).toBe("<−0.75%");
    expect(formatQuoteDelta(-0.9938575, 75)).toBe("−0.99%");
    expect(formatQuoteDelta(-0.0000000001, 0)).toBe("−0.0000000001%");
  });

  it("expires from request start, also rejecting clock rollback", () => {
    expect(comparisonIsCurrent(5000, 4999)).toBe(false);
    expect(comparisonIsCurrent(5000, 34999)).toBe(true);
    expect(comparisonIsCurrent(5000, 35000)).toBe(false);
  });
});

describe("Exit cost display", () => {
  const sizes = [
    { amountRaw: "50000000", exit: { returnedRaw: "49687500", changePct: -0.625 } },
    { amountRaw: "100000000", exit: null },
    { amountRaw: "200000000", exit: { returnedRaw: "197500000", changePct: -1.25 } },
  ];

  it("scales losses and the limit together, leaving a missing leg unscored", () => {
    expect(compareCosts(sizes, 75)).toEqual({
      within: 1, priced: 2, marker: 60,
      series: [{ fits: true, width: 50 }, null, { fits: false, width: 100 }],
    });
    const raised = compareCosts(sizes, 250);
    expect(raised.within).toBe(2);
    expect(raised.marker).toBe(100);
    expect(raised.series[0]?.width).toBe(25);
  });

  it("does not turn a favorable quote into a loss or count an invalid budget", () => {
    const favorable = [{ amountRaw: "100", exit: { returnedRaw: "101", changePct: 1 } }];
    expect(compareCosts(favorable, 0)).toMatchObject({ within: 1, marker: 0, series: [{ width: 0 }] });
    expect(compareCosts(sizes, null)).toMatchObject({ within: 0, priced: 2, marker: null });
    expect(compareCosts([], 0)).toEqual({ within: 0, priced: 0, marker: 0, series: [] });
  });

  it("preserves the one-atom boundary even if the chart cannot resolve the difference", () => {
    const amountRaw = "10000000000000000000";
    const over = { amountRaw, exit: { returnedRaw: "9924999999999999999", changePct: -0.75 } };
    expect(compareCosts([over], 75)).toMatchObject({ within: 0, series: [{ fits: false }] });
  });

  it("computes turnover only for observed positive finite inputs", () => {
    expect(poolTurnover(7350000, 350000)).toBe(21);
    for (const missing of [null, 0, -1, Infinity, NaN]) {
      expect(poolTurnover(missing, 1)).toBeNull();
      expect(poolTurnover(1, missing)).toBeNull();
    }
  });
});

const request: ComparisonRequest = {
  intent: { inputMint: "USDC", outputMint: "PUNCH", amountRaw: "200000000", slippageBps: 50 },
  quoteDecimals: 6, baseDecimals: 6, minimumRaw: "1000000",
};

// Recorded 50 and 200 USDC observations from docs/demo.md. No historical 100 USDC exit.
const fills: Record<string, string> = {
  "50000000": "19878984971", "19878984971": "49708198",
  "100000000": "39700000000",
  "200000000": "79251448165", "79251448165": "198012285",
};

function stubQuotes(change?: (amount: string, quote: Record<string, unknown>) => Response | void) {
  const fetcher = vi.fn(async (url: string) => {
    const qs = new URL(url, "https://local.test").searchParams;
    const amount = qs.get("amountRaw")!;
    const outAmount = fills[amount] ?? "10";
    const quote = {
      network: "solana", observedAt: Date.now(), source: "jupiter-live", inputMint: qs.get("inputMint"), outputMint: qs.get("outputMint"),
      inAmount: amount, outAmount, otherAmountThreshold: String(BigInt(outAmount) * BigInt(995) / BigInt(1000)),
      slippageBps: 50,
      routePlan: [{ dexLabel: "Venue", ammKey: "pool", percent: 100,
        inputMint: qs.get("inputMint"), outputMint: qs.get("outputMint") }],
      inputDecimals: Number(qs.get("inputDecimals")), outputDecimals: Number(qs.get("outputDecimals")),
      priceImpactPct: 0.02, contextSlot: 42,
    };
    return change?.(amount, quote) ?? (fills[amount] ? Response.json({ quote, fetchedAt: new Date(quote.observedAt).toISOString() }) : new Response(null, { status: 503 }));
  });
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}

const compare = () => compareOrderSizes(request, new AbortController().signal);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Independent exact Jupiter quote pairs", () => {
  it("reproduces both walkthrough deltas and never interpolates a missing exit", async () => {
    const fetcher = stubQuotes();
    const { rows } = await compare();
    expect(fetcher).toHaveBeenCalledTimes(6);
    expect(rows.map(row => row.exit?.deltaRaw)).toEqual(["-291802", undefined, "-1987715"]);
    expect(rows[0].exit?.changePct).toBeCloseTo(-0.583604, 8);
    expect(rows[2].exit?.changePct).toBeCloseTo(-0.9938575, 8);
    expect(rows[1].entry?.outAmount).toBe("39700000000");
    expect(rows[1].exit).toBeNull();
    expect(rows.map(row => row.exit && withinCostLimit(row.amountRaw, row.exit.returnedRaw, 75)))
      .toEqual([true, null, false]);
  });

  it("reverses both mints and decimal scales, selling the raw entry output verbatim", async () => {
    const fetcher = stubQuotes();
    const { rows } = await compareOrderSizes({ ...request, quoteDecimals: 9, baseDecimals: 0 }, new AbortController().signal);
    const urls = fetcher.mock.calls.map(([url]) => new URL(url, "https://local.test").searchParams);
    const sell = urls.find(qs => qs.get("amountRaw") === "19878984971");
    expect(Object.fromEntries(sell!)).toEqual({
      inputMint: "PUNCH", outputMint: "USDC", amountRaw: "19878984971",
      inputDecimals: "0", outputDecimals: "9", slippageBps: "50",
    });
    expect(rows[0].exit?.decimals).toBe(9);
  });

  it.each([
    { network: "wrong" }, { observedAt: 0 }, { source: "amm-fallback" }, { inputMint: "WRONG" }, { outputMint: "WRONG" }, { outputDecimals: 9 },
    { inAmount: "19878984970" }, { routePlan: [] }, { routePlan: [null] }, { routePlan: [{}] }, { otherAmountThreshold: "1" },
    { slippageBps: 51 }, { priceImpactPct: null }, { swapMode: "ExactOut" },
  ])("does not score a mismatched sell leg %j", async patch => {
    stubQuotes((amount, quote) => { if (amount === "19878984971") Object.assign(quote, patch); });
    const { rows } = await compare();
    expect(rows[0].exit).toBeNull();
    expect(rows[2].exit?.returnedRaw).toBe("198012285");
  });

  it("never requests a sale for an unverified buy, including a response with only a local estimate", async () => {
    const fetcher = stubQuotes((amount, quote) => { if (amount === "50000000") quote.source = "amm-fallback"; });
    const { rows } = await compare();
    expect(rows[0]).toEqual({ amountRaw: "50000000", entry: null, exit: null });
    expect(fetcher).toHaveBeenCalledTimes(5);
  });

  it("honors rate limiting without automatic retries", async () => {
    const fetcher = stubQuotes(() => new Response(null, { status: 429, headers: { "Retry-After": "22" } }));
    const { rows, startedAt, rateLimitedUntil } = await compare();
    expect(rateLimitedUntil).toBeGreaterThanOrEqual(startedAt + 22_000);
    expect(rows.every(row => !row.exit && !row.entry)).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("drops late responses when the batch deadline elapses, even if a transport ignores abort", async () => {
    const deadline = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
    const fetcher = stubQuotes(() => { deadline.abort(); });
    const { rows, timedOut } = await compare();
    expect(timedOut).toBe(true);
    expect(rows.every(row => !row.entry && !row.exit)).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("skips an invalid comparison and discards an abandoned snapshot before selling", async () => {
    const controller = new AbortController();
    const fetcher = stubQuotes(() => { controller.abort(); });
    await expect(compareOrderSizes({ ...request, baseDecimals: -1 }, controller.signal)).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
    await expect(compareOrderSizes(request, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
});
