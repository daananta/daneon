import { NextRequest } from "next/server";
import { afterEach, expect, it, vi } from "vitest";
import { GET } from "@/app/api/terminal/market-risk/route";
import { bisonInventory, valueBisonInventory } from "../market-risk/bison-reserves";
import { BISON_SOL_USDC, MARKET } from "../market-risk/policy";
import { sellLimit, reviewSizeChoice } from "../market-risk/exit-review";
import { matchRoute, sellCoverage, sellExposure } from "../market-risk/route-exposure";
import { SOL_MINT, USDC_MINT } from "../solana-onchain";
import recorded from "./fixtures/bison-sol-usdc.json";

// Public market and two canonical SPL accounts in one confirmed RPC response.
const at = Date.parse("2026-12-13T03:01:21Z");
const prices = {
  [SOL_MINT]: { usd: 57.58, last_updated_at: at / 1000 - 12 },
  [USDC_MINT]: { usd: 0.99987, last_updated_at: at / 1000 - 12 },
};
const balances = bisonInventory(recorded)!;
const valuation = valueBisonInventory(balances, prices, at)!;
const hop = { inputMint: SOL_MINT, outputMint: USDC_MINT, ammKey: BISON_SOL_USDC,
  inAmount: "1000000000", outAmount: "57400000", dexLabel: "BisonFi" };
const legs = {
  entry: { inputMint: USDC_MINT, outputMint: SOL_MINT, inAmount: "58000000", outAmount: hop.inAmount, routePlan: [] },
  exit: { returnedRaw: hop.outAmount, routePlan: [hop] },
};
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it("verifies both canonical vaults and marks each side independently, including USDC", () => {
  expect(balances).toEqual({ slot: 480848746, sol: "20191.854405426", usdc: "2849697.870349" });
  expect(valuation.reserve).toBeCloseTo(20191.854405426 * 57.58 + 2849697.870349 * 0.99987, 8);
  expect(valuation.observedAt).toBe(at - 12000);
  expect(valuation.activity.hourly).toBeNull();
  expect(valuation.tape).toBeNull();
  const duringRequest = { ...prices, [SOL_MINT]: { usd: 57, last_updated_at: at / 1000 + 1 } };
  expect(valueBisonInventory(balances, duringRequest, at, at + 1500)?.estimate.solAt).toBe(at + 1000);
  expect(valueBisonInventory(balances, duringRequest, at, at + 500)).toBeNull();
  expect(valueBisonInventory(balances, { [SOL_MINT]: prices[SOL_MINT] }, at)).toBeNull();
  for (const ts of [at + 1000, at - MARKET.maxAgeMs]) {
    expect(valueBisonInventory(balances, { ...prices, [SOL_MINT]: { usd: 57, last_updated_at: ts / 1000 } }, at)).toBeNull();
  }
  expect(valueBisonInventory(balances, { ...prices, [USDC_MINT]: { ...prices[USDC_MINT], usd: 0 } }, at)).toBeNull();
});

it("rejects different program IDs, incomplete batches and changed market, vault or mint bindings", () => {
  for (const i of [0, 1, 2]) {
    const snapshot = structuredClone(recorded);
    snapshot.value[i].owner = SOL_MINT;
    expect(bisonInventory(snapshot)).toBeNull();
  }
  expect(bisonInventory({ ...recorded, value: recorded.value.slice(0, 2) })).toBeNull();
  for (const [i, offset] of [[0, 120], [0, 152], [0, 184], [0, 216], [1, 32], [2, 0], [2, 108]]) {
    const snapshot = structuredClone(recorded);
    const raw = Buffer.from(snapshot.value[i].data[0], "base64");
    raw[offset] ^= 1;
    snapshot.value[i].data[0] = raw.toString("base64");
    expect(bisonInventory(snapshot)).toBeNull();
  }
});

it("keeps reserves out of the strict TVL filter and requires a fresh matching quote for opt-in", () => {
  const matched = matchRoute([hop], [valuation], at);
  expect(sellCoverage(matched)).toEqual({ total: 1, tvl: 0, estimates: 1 });
  expect(sellCoverage(matchRoute([hop], [valuation], valuation.observedAt + MARKET.maxAgeMs)))
    .toEqual({ total: 1, tvl: 0, estimates: 0 });
  expect(sellLimit(sellExposure(legs, matched), 1)).toBe("unknown");
  expect(sellLimit(sellExposure(legs, matched, true), 1)).toBe("fits");
  expect(sellExposure(legs, matched, true)?.peak?.estimated).toBe(true);
  const intent = { inputMint: USDC_MINT, outputMint: SOL_MINT, amountRaw: legs.entry.inAmount, slippageBps: 50 };
  const choice = { intent, costBps: 150, capBps: 1, returnedRaw: hop.outAmount };
  expect(reviewSizeChoice(choice, intent, hop.outAmount, sellExposure(legs, matched, true))?.tvl).toBe("unknown");
  const larger = { ...legs, entry: { ...legs.entry, inAmount: "1000000000" } };
  expect(sellLimit(sellExposure(larger, matched, true), 1)).toBe("over");
  expect(matchRoute([hop], [valuation], valuation.observedAt + MARKET.maxAgeMs)[0].pool).toBeNull();
  expect(matchRoute([{ ...hop, inputMint: BISON_SOL_USDC }], [valuation], at)[0].pool).toBeNull();
  expect(matchRoute([{ ...hop, ammKey: SOL_MINT }], [valuation], at)[0].pool).toBeNull();
  expect(matchRoute([{ ...hop, inputMint: USDC_MINT, outputMint: SOL_MINT }], [valuation], at)[0].pool).toBe(valuation);
});

it("only adds a single shared price and RPC read on explicit comparison with a missing BisonFi pool", async () => {
  vi.useFakeTimers(); vi.setSystemTime(at);
  vi.stubEnv("COINGECKO_API_TIER", "pro"); vi.stubEnv("COINGECKO_API_KEY", "test");
  const requests: string[] = [];
  const rpc = vi.fn(async (params: string[]) => {
    expect(params).toEqual([BISON_SOL_USDC, "ATRsNGv2nDw7hSMfkUTBoVUDsFDwN7po7KbecyiGWNB4",
      "2Y7HATmn9aJBcxCskE5V2U2epmjvkZmB51zTJBbhj4cU"]);
    return Response.json({ result: recorded });
  });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/api/v3/key")) return Response.json({ monthly_call_credit: 500000,
      current_total_monthly_calls: 100, current_remaining_monthly_calls: 499900 });
    requests.push(url);
    if (init.method === "POST") return rpc(JSON.parse(String(init.body)).params[0]);
    if (url.includes("/simple/token_price/solana")) return Response.json(prices);
    return Response.json({ data: [] });
  });
  const request = (pool: string, extra: string) => GET(new NextRequest(
    "http://localhost/api/terminal/market-risk?kind=routes&mint=" + SOL_MINT + "&pools=" + pool + extra));
  expect(await (await request(BISON_SOL_USDC, "")).json()).toEqual([]);
  expect(await (await request(SOL_MINT, "&compare=1")).json()).toEqual([]);
  expect(requests.every(url => url.includes("/multi/"))).toBe(true);
  const responses = await Promise.all([1, 2, 3].map(() => request(BISON_SOL_USDC, "&compare=1")));
  for (const response of responses) expect(await response.json()).toEqual([valuation]);
  expect(requests.filter(url => url.includes("/simple/token_price/"))).toHaveLength(1);
  expect(rpc).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(MARKET.maxAgeMs);
  expect(await (await request(BISON_SOL_USDC, "&compare=1")).json()).toEqual([]);
});

it("fills only missing reserves, preserving actual activity and a provider's explicit zero", async () => {
  vi.useFakeTimers(); vi.setSystemTime(at + 2 * MARKET.maxAgeMs);
  vi.stubEnv("COINGECKO_API_TIER", "pro"); vi.stubEnv("COINGECKO_API_KEY", "test");
  const id = "solana_" + BISON_SOL_USDC;
  const relation = (id: string) => ({ data: { id } });
  const pool = { id, type: "pool", attributes: { address: BISON_SOL_USDC, reserve_in_usd: null as null | string,
    pool_created_at: "2025-01-01T00:00:00Z", volume_usd: { h1: "125", h6: "250" } },
    relationships: { base_token: relation("solana_" + SOL_MINT), quote_token: relation("solana_" + USDC_MINT), dex: relation("bisonfi") } };
  const rpc = vi.fn(() => Response.json({ result: recorded }));
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/api/v3/key")) return Response.json({ monthly_call_credit: 500000,
      current_total_monthly_calls: 100, current_remaining_monthly_calls: 499900 });
    if (init.method === "POST") return rpc();
    if (url.includes("/simple/token_price/solana")) {
      const price = { usd: 1, last_updated_at: Date.now() / 1000 };
      return Response.json({ [SOL_MINT]: { ...price, usd: 58 }, [USDC_MINT]: price });
    }
    return Response.json({ data: [pool] });
  });
  const read = async () => (await GET(new NextRequest("http://localhost/api/terminal/market-risk?kind=routes&mint=" +
    SOL_MINT + "&pools=" + BISON_SOL_USDC + "&compare=1"))).json();
  for (const reserve of ["0", "100"]) {
    pool.attributes.reserve_in_usd = reserve;
    expect(await read()).toMatchObject([{ reserve: Number(reserve), source: "coingecko-pro" }]);
    vi.advanceTimersByTime(31000);
  }
  expect(rpc).not.toHaveBeenCalled();
  pool.attributes.reserve_in_usd = null;
  expect(await read()).toMatchObject([{ source: "solana-rpc+coingecko", activity: { hourly: 125 },
    estimate: { slot: balances.slot } }]);
  expect(rpc).toHaveBeenCalledTimes(1);
});
