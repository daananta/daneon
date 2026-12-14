import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET } from "@/app/api/terminal/market-risk/route";
import { clearCoinGeckoCachesForTest, fetchTokenSafetyAndTrades } from "@/lib/coingecko";
import { pool as recorded, orders } from "./fixtures/punch-order-sizes.json";

const { address: pool, baseMint: mint, quoteMint: quote } = recorded;
const other = orders[0].exit.routePlan[0].ammKey;
const now = Date.parse("2026-12-12T11:30:00Z");
function mockMarket(upstream: (url: string) => Promise<Response>) {
  vi.stubGlobal("fetch", (url: string) => url.endsWith("/api/v3/key")
    ? Promise.resolve(Response.json({
      monthly_call_credit: 500000, current_total_monthly_calls: 1, current_remaining_monthly_calls: 499999,
    }))
    : upstream(url));
}
const request = (qs: string) => GET(new NextRequest("http://localhost/api/terminal/market-risk?mint=" + mint + "&" + qs));
const selected = (address: string) => request("kind=pool&pool=" + address + "&quote=" + quote);
function sample(address: string, dex = "pumpswap") {
  return {
    id: "solana_" + address, type: "pool",
    attributes: { address, reserve_in_usd: "350000", pool_created_at: "2026-01-01T02:00:00Z" },
    relationships: { base_token: { data: { id: "solana_" + mint } },
      quote_token: { data: { id: "solana_" + quote } }, dex: { data: { id: dex } } },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  vi.stubEnv("COINGECKO_API_TIER", "pro");
  vi.stubEnv("COINGECKO_API_KEY", "test-only");
  clearCoinGeckoCachesForTest();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  clearCoinGeckoCachesForTest();
});

it("batches unique AMM keys, keeps missing pools unknown and never requests LP events for DLMM", async () => {
  const upstream = vi.fn(async () => Response.json({ data: [sample(other, "meteora"), sample(quote)] }));
  mockMarket(upstream);
  const call = (pools: string) => request("kind=routes&pools=" + pools);
  const [a, b] = await Promise.all([call([pool, other, pool].join(",")), call([other, pool].join(","))]);
  expect(await a.json()).toMatchObject([{ address: other, liquidity: null, observedAt: now }]);
  expect(await b.json()).toHaveLength(1);
  vi.advanceTimersByTime(1000);
  expect(await (await call([pool, other].join(","))).json()).toMatchObject([{ observedAt: now }]);
  expect(upstream).toHaveBeenCalledTimes(1);
});

it("asks for flagged swaps explicitly and keeps independent observations during a partial outage", async () => {
  const upstream = vi.fn(async (url: string) => {
    if (url.includes("liquidity_events")) return new Response(null, { status: 429 });
    if (url.includes("/trades?include_anomalous=true")) return Response.json({ data: [{
      id: "s", attributes: { kind: "sell", block_timestamp: new Date(now).toISOString(), from_token_address: mint,
        to_token_address: quote, volume_in_usd: "10", tx_from_address: "one", is_anomalous: true },
    }] });
    if (url.includes("/info")) return Response.json({ data: { attributes: { address: mint, holders: {
      distribution_percentage: { top_10: "44.234" }, last_updated: new Date(now - 30000).toISOString(),
    } } } });
    return Response.json({ data: sample(pool) });
  });
  mockMarket(upstream);
  const res = await selected(pool);
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(await res.json()).toMatchObject({
    pool: { address: pool, liquidity: null, activity: { hourly: null, changePct: null } },
    tape: { flagged: 1, count: 1 }, holders: { top10: 44.234, updatedAt: now - 30000 },
  });
  expect(upstream.mock.calls.filter(([url]) => url.includes("/liquidity_events"))).toHaveLength(1);
});

it("shares raw token readings, preserves threshold precision and rejects another mint", async () => {
  const upstream = vi.fn(async () => Response.json({ data: { attributes: { address: mint, holders: {
    distribution_percentage: { top_10: "39.9999" }, last_updated: new Date(now - 30000).toISOString(),
  } } } }));
  mockMarket(upstream);
  const [a, b] = await Promise.all([fetchTokenSafetyAndTrades(mint, ""), fetchTokenSafetyAndTrades(mint, "")]);
  expect(upstream).toHaveBeenCalledTimes(1);
  expect(a.top10HolderPct).toBe(39.9999);
  expect(b.top10HolderPct).toBe(39.9999);
  expect((await fetchTokenSafetyAndTrades(quote, "")).top10HolderPct).toBeNull();
});

it("rejects missing inputs and excessive batch sizes without market calls", async () => {
  const upstream = vi.fn();
  mockMarket(upstream);
  for (const q of ["kind=pool", "kind=thresholds&pool=" + pool, "kind=kamino&collateral=other", "kind=routes&pools=", "kind=routes&pools=" + Array(13).fill(pool).join(","),
    "kind=history&pool=" + pool + "&quote=" + mint]) {
    expect((await request(q)).status).toBe(400);
  }
  expect(upstream).not.toHaveBeenCalled();
});

it("rejects unrelated pool metadata before loading token data", async () => {
  const upstream = vi.fn(async () => Response.json({ data: sample(quote) }));
  mockMarket(upstream);
  expect((await selected(other)).status).toBe(503);
  expect(upstream).toHaveBeenCalledTimes(1);
});

it("keeps holder and event data unknown on the public tier without mixing in Pro observations", async () => {
  vi.stubEnv("COINGECKO_API_TIER", "public");
  const upstream = vi.fn(async (url: string) => url.includes("/pools/" + pool + "?")
    ? Response.json({ data: sample(pool) }) : new Response(null, { status: 503 }));
  mockMarket(upstream);
  const result = await selected(pool);
  expect(await result.json()).toMatchObject({ pool: { source: "geckoterminal-public", liquidity: null },
    tape: null, holders: null });
  expect(upstream.mock.calls.every(([url]) => !url.includes("pro-api") && !url.includes("liquidity_events"))).toBe(true);
});

it("binds threshold candles to a verified base and shares the same read across repeated views", async () => {
  const addr = "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE";
  const item = sample(addr);
  const yesterday = Math.floor(now / 86_400_000) * 86400 - 86400;
  const upstream = vi.fn(async (url: string) => url.includes("/ohlcv/day?")
    ? Response.json({ meta: { base: { address: mint }, quote: { address: quote } },
        data: { attributes: { ohlcv_list: [[yesterday, 100, 120, 95, 110, 200]] } } })
    : Response.json({ data: { ...item, attributes: { ...item.attributes, base_token_price_usd: "111" } } }));
  mockMarket(upstream);
  const query = "kind=thresholds&pool=" + addr + "&quote=" + quote;
  const [first, second] = await Promise.all([request(query), request(query)]);
  expect(await first.json()).toMatchObject({ pool: { price: 111, base: mint },
    history: { pairs: 0, sigma: null, bars: [{ time: yesterday, low: 95, high: 120, close: 110 }] } });
  expect(second.status).toBe(200);
  expect((await request(query)).status).toBe(200);
  expect(upstream).toHaveBeenCalledTimes(2);
  expect(upstream.mock.calls[1][0]).toContain("limit=92&currency=usd&token=base&include_empty_intervals=false");
});

it("only samples named exit pools on demand and shares simultaneous trade reads", async () => {
  const upstream = vi.fn(async (url: string) => url.includes("/trades?")
    ? Response.json({ data: [{ id: "a", attributes: { kind: "sell", from_token_address: mint, to_token_address: quote,
        volume_in_usd: "7", is_anomalous: true, block_timestamp: new Date(now).toISOString() } }] })
    : Response.json({ data: [sample(other, "meteora")] }));
  mockMarket(upstream);
  const q = "kind=routes&pools=" + other + "&exits=";
  expect((await request(q + pool)).status).toBe(400);
  expect((await request(q + [other, other, other].join(","))).status).toBe(400);
  const [a, b] = await Promise.all([request(q + other), request(q + other)]);
  expect(await a.json()).toMatchObject([{ address: other, tape: { flagged: 1, count: 1 } }]);
  expect(await b.json()).toHaveLength(1);
  expect(upstream.mock.calls.filter(([url]) => url.includes("/trades?include_anomalous=true"))).toHaveLength(1);
});
