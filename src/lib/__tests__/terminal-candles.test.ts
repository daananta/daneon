import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/terminal/candles/route";

const pool = "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE";
const candles = (tf: string) => GET(new NextRequest(
  `http://localhost/api/terminal/candles?pool=${pool}&tf=${tf}`
));
const market = (ohlcv_list: number[][]) => Response.json({ data: { attributes: { ohlcv_list } } });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("Terminal pool history", () => {
  it("shares a concurrent read for the same interval, then retries after a throttle", async () => {
    vi.stubEnv("COINGECKO_API_TIER", "public");
    const fetcher = vi.fn()
      .mockImplementationOnce(async () => new Response(null, { status: 429 }))
      .mockImplementation(async () => market([[1700000000, 9, 10, 8, 9, 11]]));
    vi.stubGlobal("fetch", fetcher);
    const results = await Promise.all([candles("4h"), candles("4h"), candles("1h")]);
    expect(results.map(response => response.status)).toEqual([503, 503, 200]);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect((await candles("4h")).status).toBe(200);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("rejects unsupported intervals before requesting any history", async () => {
    const fetcher = vi.fn().mockResolvedValue(market([]));
    vi.stubGlobal("fetch", fetcher);
    expect((await candles("1s")).status).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("retains the observation time across cache hits, labels stale bars and bounds the fallback", async () => {
    vi.stubEnv("COINGECKO_API_TIER", "public");
    vi.useFakeTimers();
    const fetcher = vi.fn().mockResolvedValueOnce(market([
      [1700000180, 102, 104, 101, 104, 87],
      [1700000000, 100, 102, 99, 102, 11],
    ])).mockImplementation(async () => new Response(null, { status: 429 }));
    vi.stubGlobal("fetch", fetcher);
    const first = await (await candles("1m")).json();
    expect(first.candles.map((c: { time: number }) => c.time)).toEqual([1700000000, 1700000180]);
    vi.advanceTimersByTime(5_000);
    expect((await (await candles("1m")).json()).fetchedAt).toBe(first.fetchedAt);
    expect(fetcher).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(20_000);
    const stale = await candles("1m");
    expect(stale.headers.get("cache-control")).toContain("no-store");
    expect(await stale.json()).toMatchObject({ stale: true, candles: first.candles, fetchedAt: first.fetchedAt });
    vi.advanceTimersByTime(6 * 60_000);
    expect((await candles("1m")).status).toBe(503);
  });

  it("distinguishes an empty market from a throttled data provider", async () => {
    vi.stubEnv("COINGECKO_API_TIER", "public");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(market([]))
      .mockImplementation(async () => new Response(null, { status: 429 })));
    const empty = await candles("5m");
    expect(empty.status).toBe(200);
    expect((await empty.json()).candles).toEqual([]);
    const unavailable = await candles("5m");
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toMatchObject({ code: "HISTORY_RATE_LIMITED" });
  });
});

describe("Terminal market panels", () => {
  it("preserves the pool observation time, discloses stale prices, and stops serving expired snapshots", async () => {
    vi.stubEnv("COINGECKO_API_TIER", "public");
    vi.useFakeTimers();
    const { GET: details } = await import("@/app/api/terminal/pool-full/route");
    const request = () => details(new NextRequest(`http://localhost/api/terminal/pool-full?pool=${pool}`));
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json({
      data: {
        attributes: { address: pool, name: "SOL / USDC", base_token_price_usd: "59.8" },
        relationships: {
          base_token: { data: { id: "solana_So11111111111111111111111111111111111111112" } },
          quote_token: { data: { id: "solana_EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" } },
        },
      },
    })).mockImplementation(async () => new Response(null, { status: 429 })));
    const original = await (await request()).json();
    expect(original).toMatchObject({ stale: false, poolDetail: { priceUsd: 59.8 } });
    expect(Date.parse(original.fetchedAt)).toBe(Date.now());
    vi.advanceTimersByTime(5000);
    expect((await (await request()).json()).fetchedAt).toBe(original.fetchedAt);
    vi.advanceTimersByTime(30000);
    const cached = await request();
    expect(cached.headers.get("cache-control")).toContain("no-store");
    expect(await cached.json()).toMatchObject({ stale: true, fetchedAt: original.fetchedAt });
    vi.advanceTimersByTime(360000);
    expect((await request()).status).toBe(502);
  });

  it("reports trade tape outages separately from an empty response and permits retry", async () => {
    vi.stubEnv("COINGECKO_API_TIER", "public");
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 429 }))
      .mockResolvedValueOnce(Response.json({ data: [] })));
    const { GET: panel } = await import("@/app/api/terminal/trades-holders/route");
    const request = () => panel(new NextRequest(`http://localhost/api/terminal/trades-holders?pool=${pool}`));
    const failed = await request();
    expect(failed.headers.get("cache-control")).toContain("no-store");
    expect((await failed.json()).unavailable).toEqual(["transactions"]);
    expect(await (await request()).json()).toMatchObject({ trades: [], unavailable: [] });
  });

  it("never values a holder from a different pool's base token or unrelated trade", async () => {
    vi.stubEnv("COINGECKO_API_TIER", "pro");
    vi.stubEnv("COINGECKO_API_KEY", "unit-test");
    const { GET: panel } = await import("@/app/api/terminal/trades-holders/route");
    const mint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
    vi.stubGlobal("fetch", vi.fn(async (input) => {
      const url = String(input);
      if (url.endsWith("/api/v3/key")) return Response.json({
        monthly_call_credit: 500000, current_total_monthly_calls: 1, current_remaining_monthly_calls: 499999,
      });
      if (url.includes("/top_holders")) return Response.json({ data: [{ address: "holder", amount: 5 }] });
      if (url.includes("/trades")) return Response.json({ data: [{ attributes: { tx_hash: "trade",
        block_timestamp: "2026-12-01T12:00:00Z", kind: "sell", price_from_in_usd: 140,
        from_token_amount: 1, to_token_amount: 140, volume_in_usd: 140 } }] });
      return Response.json({ data: [{ attributes: { address: pool, name: "SOL / USDC",
        base_token_price_usd: 150, reserve_in_usd: 900000, volume_usd: { h24: 800000 } },
        relationships: { base_token: { data: { id: "solana_So11111111111111111111111111111111111111112" } },
          quote_token: { data: { id: "solana_" + mint } } } }] });
    }));
    const response = await panel(new NextRequest(`http://localhost/api/terminal/trades-holders?mint=${mint}&pool=${pool}`));
    const result = await response.json();
    expect(result.holders[0].valueUsd).toBeNull();
    expect(result.holders[0]).toMatchObject({ amount: 5, percentage: null, rank: null });
    expect(result.relatedPools).toEqual([]);
  });
});
