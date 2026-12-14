import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as list } from "@/app/api/pools/route";
import { GET as tape } from "@/app/api/terminal/trades-holders/route";
import { clearCoinGeckoCachesForTest, fetchJsonWithFallback, fetchPoolOhlcv90d } from "@/lib/coingecko";

const pool = "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE";
const second = "EP2ib6dYdEeqD8MfE2ezHCxX3kP3K2eLKkirfPm5eyMx";
const lookup = () => list(new NextRequest("http://localhost/api/pools?q=SOL"));
const trades = (address: string) => tape(new NextRequest(
  "http://localhost/api/terminal/trades-holders?pool=" + address
));
const throttle = () => new Response(null, { status: 429 });
const market = () => Response.json({ data: [{
  id: "solana_" + pool, type: "pool",
  attributes: { address: pool, name: "SOL / USDC", base_token_price_usd: "100",
    volume_usd: { h24: "500000" }, reserve_in_usd: "750000" },
  relationships: {
    base_token: { data: { id: "solana_So11111111111111111111111111111111111111112" } },
    quote_token: { data: { id: "solana_EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" } },
  },
}] });
const trade = (hash: string) => Response.json({ data: [{ attributes: {
  tx_hash: hash, block_timestamp: "2026-12-01T00:00:00Z", price_to_in_usd: 42,
  from_token_amount: 42, to_token_amount: 1, volume_in_usd: 42, kind: "buy",
} }] });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("COINGECKO_API_TIER", "public");
  clearCoinGeckoCachesForTest();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  clearCoinGeckoCachesForTest();
});

describe("Market outages and recovery", () => {
  it.each(["15", "Tue, 01 Dec 2026 00:00:15 GMT"])("honors Retry-After %s for the affected resource", async hint => {
    vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
    const request = vi.fn().mockResolvedValueOnce(new Response(null,
      { status: 429, headers: { "retry-after": hint } })).mockImplementation(async () => market());
    vi.stubGlobal("fetch", request);
    await expect(fetchJsonWithFallback("/x")).rejects.toThrow("429");
    vi.advanceTimersByTime(14_999);
    await expect(fetchJsonWithFallback("/x")).rejects.toThrow("429");
    expect(request).toHaveBeenCalledTimes(1);
    await fetchJsonWithFallback("/y");
    vi.advanceTimersByTime(1);
    await fetchJsonWithFallback("/x");
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("dates a list from the upstream read, including cache hits, then expires it on a sustained outage", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(market()).mockImplementation(async () => throttle()));
    const first = await (await lookup()).json();
    expect(first.pools).toHaveLength(1);
    expect(Date.parse(first.fetchedAt)).toBe(Date.now());
    vi.advanceTimersByTime(20_000);
    expect((await (await lookup()).json()).fetchedAt).toBe(first.fetchedAt);
    vi.advanceTimersByTime(41_000);
    const stale = await lookup();
    expect(stale.headers.get("cache-control")).toBe("no-store");
    expect(await stale.json()).toMatchObject({ stale: true, fetchedAt: first.fetchedAt, pools: first.pools });
    vi.advanceTimersByTime(239_000);
    expect(await (await lookup()).json()).toMatchObject({ fetchedAt: null, pools: [], source: "fallback" });
  });

  it("never resurrects a search result after an authoritative empty response", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(market()).mockResolvedValueOnce(Response.json({ data: [] }))
      .mockImplementation(async () => throttle()));
    expect((await (await lookup()).json()).pools).toHaveLength(1);
    vi.advanceTimersByTime(61_000);
    expect((await (await lookup()).json()).pools).toEqual([]);
    vi.advanceTimersByTime(11_000);
    expect(await (await lookup()).json()).toMatchObject({ pools: [], source: "fallback" });
  });

  it("bounds historical replay on repeated throttles", async () => {
    vi.setSystemTime(new Date("2026-12-01T09:00:00Z"));
    const market = { address: pool, baseMint: "So11111111111111111111111111111111111111112",
      quoteMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" };
    const meta = { base: { address: market.baseMint }, quote: { address: market.quoteMint } };
    const rows = [1, 2, 3].map(i => [(Math.floor(Date.now() / 86_400_000) - i) * 86400, 99, 101, 98, 100, 12]);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json({ meta, data: { attributes: { ohlcv_list: rows } } }))
      .mockImplementation(async () => throttle()));
    expect((await fetchPoolOhlcv90d(pool, market)).candles).toHaveLength(3);
    vi.advanceTimersByTime(121_000);
    expect((await fetchPoolOhlcv90d(pool, market)).stale).toBe(true);
    vi.advanceTimersByTime(179_000);
    expect(await fetchPoolOhlcv90d(pool, market)).toMatchObject({ candles: [], unavailableReason: "rate-limited" });
  });

  it("shares the tape, keeps the original time, isolates pools and restores fresh data on retry", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(trade("first")).mockResolvedValueOnce(throttle())
      .mockResolvedValueOnce(throttle()).mockResolvedValueOnce(trade("second")).mockImplementation(async () => throttle());
    vi.stubGlobal("fetch", fetcher);
    const responses = await Promise.all([trades(pool), trades(pool)]);
    const first = await responses[0].json();
    expect(fetcher).toHaveBeenCalledOnce();
    expect(first.trades[0].txHash).toBe("first");
    vi.advanceTimersByTime(31_000);
    const stale = await trades(pool);
    expect(stale.headers.get("cache-control")).toBe("no-store");
    expect(await stale.json()).toMatchObject({
      trades: first.trades, tradesFetchedAt: first.tradesFetchedAt, tradesStale: true, unavailable: [],
    });
    expect(await (await trades(second)).json()).toMatchObject({ trades: [], unavailable: ["transactions"] });
    const recovered = await (await trades(pool)).json();
    expect(recovered.trades[0].txHash).toBe("second");
    expect(recovered.tradesStale).toBe(false);
    vi.advanceTimersByTime(120_000);
    expect(await (await trades(pool)).json()).toMatchObject({
      trades: [], tradesFetchedAt: null, unavailable: ["transactions"],
    });
  });
});
