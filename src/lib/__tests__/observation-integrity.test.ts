import { afterEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { PublicKey } from "@solana/web3.js";
import { GET } from "@/app/api/jupiter-quote/route";
import { SOL_MINT, TOKEN_PROGRAM_ID, USDC_MINT } from "../solana-assets";
import { POST as requestSwap } from "@/app/api/jupiter-swap/route";
import { POST as requestSimulation } from "@/app/api/jupiter-simulate/route";
import { resetRateLimitStore } from "../rate-limit";
import { fetchJupiterDirectSwapQuote, fetchJupiterLiveQuote, MissingMintDecimals, normalizeJupiterPriceImpactPct } from "../solana-onchain";
import { includedById, solanaPoolIdentity } from "../market-risk/pool-identity";
import { plannerBuyQuote, readTicketQuote, ticketParams } from "../ticket-quote";
import { readExitQuote } from "../round-trip-quotes";

const at = Date.parse("2026-12-13T03:00:00Z");
const pubkey = (i: number) => new PublicKey(new Uint8Array(32).fill(i)).toBase58();
const direct = { inputMint: USDC_MINT, outputMint: SOL_MINT, amountRaw: "1234567", slippageBps: 50 };
const query = ticketParams(direct, 6, 9, 2000, 20);
const api = (qs: string) => GET(new NextRequest("http://localhost/api/jupiter-quote?" + qs));
function quote(mint = SOL_MINT) {
  return { inputMint: USDC_MINT, outputMint: mint, inAmount: direct.amountRaw,
    outAmount: "1", otherAmountThreshold: "1", slippageBps: 50, contextSlot: 50, priceImpactPct: "0.001",
    routePlan: [{ percent: 100, swapInfo: { label: "Orca", inputMint: USDC_MINT, outputMint: mint, ammKey: pubkey(80) } }] };
}
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it("retains the original observation across server cache hits, client receipt and reverse lookup", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(at);
  const upstream = vi.fn(async () => Response.json(quote()));
  vi.stubGlobal("fetch", upstream);
  const first = await (await api(query)).json();
  expect(first.quote).toMatchObject({ network: "solana", inputDecimals: 6, outputDecimals: 9, observedAt: at, outAmountUi: 1e-9 });
  vi.setSystemTime(at + 3999);
  const second = await (await api(query)).json();
  expect(second.fetchedAt).toBe(first.fetchedAt);
  expect(upstream).toHaveBeenCalledTimes(1);
  vi.setSystemTime(at + 4000);
  const fresh = await (await api(query)).json();
  expect(fresh.quote.observedAt).toBe(at + 4000);
  expect(upstream).toHaveBeenCalledTimes(2);
  const signal = new AbortController().signal;
  vi.stubGlobal("fetch", async () => Response.json(second));
  const entry = await readTicketQuote(query, signal);
  expect(entry.observedAt).toBe(at);
  expect(entry.receivedAt).toBe(at + 4000);
  const exit = { ...entry, inputMint: SOL_MINT, outputMint: USDC_MINT, inAmount: "1", inputDecimals: 9, outputDecimals: 6,
    outAmount: "1234500", otherAmountThreshold: "1234499", observedAt: at + 4000 };
  vi.stubGlobal("fetch", async () => Response.json({ quote: exit, fetchedAt: fresh.fetchedAt }));
  expect(await readExitQuote(entry, direct, 6, signal)).toMatchObject({ observedAt: at, deltaRaw: "-67" });
  vi.stubGlobal("fetch", async () => {
    vi.setSystemTime(at + 20001);
    return Response.json({ quote: exit, fetchedAt: fresh.fetchedAt });
  });
  expect(await readExitQuote(entry, direct, 6, signal)).toBeNull();
  for (const fetchedAt of [undefined, first.fetchedAt, "invalid", new Date(at + 21000).toISOString(), fresh.fetchedAt]) {
    vi.stubGlobal("fetch", async () => Response.json({ quote: entry, fetchedAt }));
    await expect(readTicketQuote(query, signal)).rejects.toThrow(/timestamp/);
  }
});

it.each([0, 6, 9, 18])("binds one atom to RPC decimals %i and rejects a contradictory client scale", async decimals => {
  vi.stubEnv("SOLANA_RPC_URL", "");
  const mint = pubkey(21 + decimals);
  const upstream = vi.fn(async (url: string) => url.includes("/swap/v1/quote") ? Response.json(quote(mint)) :
    Response.json({ result: { context: { slot: 20 }, value: { owner: TOKEN_PROGRAM_ID,
      data: { program: "spl-token", parsed: { type: "mint", info: { decimals, supply: "100", isInitialized: true } } } } } }));
  vi.stubGlobal("fetch", upstream);
  const params = { ...direct, outputMint: mint, outputDecimals: decimals };
  const result = await fetchJupiterDirectSwapQuote(params);
  expect(result.quote.outAmountUi).toBe(Number("1e-" + decimals));
  expect(result.quote.outAmount).toBe("1");
  await expect(fetchJupiterDirectSwapQuote({ ...params, outputDecimals: (decimals + 1) % 19 })).rejects.toThrow(MissingMintDecimals);
  expect(upstream.mock.calls.filter(([url]) => url.includes("/swap/v1/quote"))).toHaveLength(1);
});

it("denies malformed amounts, failed metadata and wrong scales even with a cached route", async () => {
  vi.stubEnv("SOLANA_RPC_URL", "");
  const upstream = vi.fn(async () => new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", upstream);
  for (const [key, value] of [["inputDecimals", "-1"], ["outputDecimals", "7.1"], ["outputDecimals", ""],
    ["slippageBps", "0"], ["slippageBps", "3.5"], ["amountRaw", "18446744073709551616"], ["amountUsd", "70"]]) {
    const qs = new URLSearchParams(query);
    qs.set(key, value);
    expect((await api(qs.toString())).status).toBe(400);
  }
  expect((await api(ticketParams(direct, 6, 0, 0, 0))).status).toBe(503);
  expect(upstream).not.toHaveBeenCalled();
  expect((await api(ticketParams({ ...direct, outputMint: pubkey(42) }, 6, 6, 0, 0))).status).toBe(503);
  expect(upstream).toHaveBeenCalled();
});

it("requires agreement between Solana pool, relationship and included identities", () => {
  const address = pubkey(5);
  const id = "solana_" + SOL_MINT;
  const pool = { id: "solana_" + address, attributes: { address },
    relationships: { base_token: { data: { id } }, quote_token: { data: { id: "solana_" + USDC_MINT } } } };
  const base = { id, type: "token", attributes: { address: SOL_MINT } };
  expect(solanaPoolIdentity(pool, includedById([base]))).toEqual({ address, baseMint: SOL_MINT, quoteMint: USDC_MINT });
  for (const rows of [[base, base], [{ ...base, attributes: { address: pubkey(6) } }], [{ ...base, type: "pool" }]]) {
    expect(solanaPoolIdentity(pool, includedById(rows))).toBeNull();
  }
  for (const bad of ["eth_" + address, "solana_bad", id]) {
    expect(solanaPoolIdentity({ ...pool, id: bad }, includedById([base]))).toBeNull();
  }
});

it("keeps the exact requested USDC quantity and separates unknown fee, zero fee and a failed buy", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(at + 86_400_000);
  const upstream = vi.fn(async (url: string) => Response.json({
    ...quote(), inAmount: new URL(url).searchParams.get("amount"),
  }));
  vi.stubGlobal("fetch", upstream);
  const params = { outputMint: SOL_MINT, poolReserveUsd: 1000, amountUsd: 0.012345 };
  const unpriced = await fetchJupiterLiveQuote(params);
  expect(unpriced.quote).toMatchObject({
    inAmount: "12345", priceImpactPct: 0.1, singlePoolImpactPct: null, slippageSavingsUsd: null,
  });
  expect(unpriced.comparisonCurve).toEqual([]);
  expect(upstream).toHaveBeenCalledTimes(1);
  const zero = await fetchJupiterLiveQuote({ ...params, feeBps: 0 });
  expect(zero.quote.singlePoolImpactPct).toBeCloseTo(100 * params.amountUsd / (420 + params.amountUsd), 12);
  expect(zero.comparisonCurve.find(row => row.isSelectedSize)?.orderSizeUsd).toBe(0.012345);
  expect(upstream).toHaveBeenCalledTimes(4);
  const withFee = await fetchJupiterLiveQuote({ ...params, feeBps: 0.4 });
  expect(withFee.quote.singlePoolImpactPct! - zero.quote.singlePoolImpactPct!).toBeCloseTo(0.004, 12);
  expect(upstream).toHaveBeenCalledTimes(4);
  expect(plannerBuyQuote(zero, SOL_MINT, params.amountUsd)).not.toBeNull();
  expect(plannerBuyQuote(zero, SOL_MINT, 0.012344)).toBeNull();
  expect(plannerBuyQuote(zero, SOL_MINT, params.amountUsd, zero.quote.observedAt! - 1)).toBeNull();
  expect(plannerBuyQuote(zero, SOL_MINT, params.amountUsd, zero.quote.observedAt! + 30000)).toBeNull();
  expect(plannerBuyQuote({ ...zero, quote: { ...zero.quote, network: undefined } }, SOL_MINT, params.amountUsd)).toBeNull();
  expect(plannerBuyQuote({ ...zero, quote: { ...zero.quote, inputDecimals: 9 } }, SOL_MINT, params.amountUsd)).toBeNull();
  expect(new URLSearchParams(ticketParams(direct, 6, 9, 2000, null)).has("feeBps")).toBe(false);
  expect(new URLSearchParams(ticketParams(direct, 6, 9, 2000, 0)).get("feeBps")).toBe("0");
  vi.stubGlobal("fetch", async () => Response.json({}, { status: 429 }));
  const missing = await fetchJupiterDirectSwapQuote({ ...direct, amountRaw: "13701", poolReserveUsd: 5000, feeBps: 30 });
  expect(missing.quote).toMatchObject({ source: "amm-fallback", priceImpactPct: null,
    jupiterPriceImpactPct: null, slippageSavingsPct: null, slippageSavingsUsd: null });
  expect(missing.quote.singlePoolImpactPct).toBeGreaterThan(0.3);
  const sell = await fetchJupiterDirectSwapQuote({ ...direct, inputMint: SOL_MINT, outputMint: USDC_MINT,
    amountRaw: "90001", poolReserveUsd: 5000, feeBps: 30 });
  expect(sell.quote.singlePoolImpactPct).toBeNull();
});

it.each(["-4", "abc", "", "10001"])("rejects invalid fee bps %s before provider work", async feeBps => {
  const upstream = vi.fn();
  vi.stubGlobal("fetch", upstream);
  const params = new URLSearchParams(query);
  params.set("feeBps", feeBps);
  expect((await api(params.toString())).status).toBe(400);
  expect(upstream).not.toHaveBeenCalled();
});

it("normalizes a Metis fraction once and preserves small, maximum and unavailable impact", () => {
  expect(normalizeJupiterPriceImpactPct("0.01")).toBe(1);
  expect(normalizeJupiterPriceImpactPct("0.00000001")).toBe(1e-6);
  expect(normalizeJupiterPriceImpactPct("1")).toBe(100);
  expect(normalizeJupiterPriceImpactPct("0")).toBe(0);
  for (const bad of ["", "0x0", false, -1, "1.0000000000001", "1e-5000", "NaN", "Infinity", null, {}]) {
    expect(normalizeJupiterPriceImpactPct(bad)).toBeNull();
  }
});

it.each([undefined, false, "-0.1", "0x0", "1.01"])("rejects invalid impact %j before a swap or simulation build", async priceImpactPct => {
  resetRateLimitStore();
  const upstream = vi.fn(async (input: string) => {
    expect(String(input)).toContain("/swap/v1/quote");
    return Response.json({ ...quote(), outAmount: "100000", otherAmountThreshold: "99500", priceImpactPct });
  });
  vi.stubGlobal("fetch", upstream);
  const req = (path: string) => new NextRequest("http://localhost/api/" + path, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...direct, userPublicKey: pubkey(6), expectedOutAmountRaw: "100000", minimumOutAmountRaw: "99500" }),
  });
  const swap = await requestSwap(req("jupiter-swap"));
  expect(await swap.json()).toMatchObject({ code: "PRICE_IMPACT_BLOCKED" });
  expect(swap.status).toBe(422);
  const simulation = await requestSimulation(req("jupiter-simulate"));
  expect(simulation.ok).toBe(false);
  expect(await simulation.json()).toMatchObject({ ok: false, priceImpactPct: null });
  expect(upstream).toHaveBeenCalledTimes(2);
  expect(upstream.mock.calls.every(([url]) => String(url).includes("/swap/v1/quote"))).toBe(true);
});
