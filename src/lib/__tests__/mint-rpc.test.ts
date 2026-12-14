import { NextRequest } from "next/server";
import { afterEach, expect, it, vi } from "vitest";
import { GET as tick } from "@/app/api/terminal/tick/route";
import { GET as intel } from "@/app/api/solana-intel/route";
import { GET as holders } from "@/app/api/terminal/trades-holders/route";
import { DEFAULT_SOLANA_RPC_FALLBACKS } from "../jupiter-simulate";
import { indexedAccounts, mintAccount, supplyShares, supportsLargestAccounts } from "../market-risk/mint-rpc";
import { fetchSolanaMintOnChainIntel, KNOWN_MINT_DECIMALS, SOL_MINT, TOKEN_PROGRAM_ID, USDC_MINT } from "../solana-onchain";

const mints = Object.keys(KNOWN_MINT_DECIMALS);
const parsed = { owner: TOKEN_PROGRAM_ID, data: { program: "spl-token", parsed: { type: "mint",
  info: { isInitialized: true, decimals: 9, supply: "1000000", mintAuthority: null, freezeAuthority: null } } } };
const payload = (slot: number, value: unknown) => Response.json({ result: { context: { slot }, value } });
const rows = mints.slice(0, 12).map(address => ({ address, amount: "40000", decimals: 9, uiAmount: 0 }));
const at = Date.parse("2026-12-13T03:00:00Z");
const usage = () => Response.json({ monthly_call_credit: 500000, current_total_monthly_calls: 100,
  current_remaining_monthly_calls: 499900 });

afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it("shares concurrent mint reads and does not send the indexed method to public defaults", async () => {
  vi.stubEnv("SOLANA_RPC_URL", "");
  const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
    expect(JSON.parse(String(init.body)).method).toBe("getAccountInfo");
    return payload(15, parsed);
  });
  vi.stubGlobal("fetch", fetcher);
  for (const url of DEFAULT_SOLANA_RPC_FALLBACKS) expect(supportsLargestAccounts(url + "/")).toBe(false);
  const responses = await Promise.all([1, 2, 3].map(() => fetchSolanaMintOnChainIntel(SOL_MINT)));
  for (const r of responses) expect(r).toMatchObject({ ok: true, slot: 15, largestAccountsStatus: "not-configured",
    largestAccounts: [], largestAccountsSlot: null, top10SupplyPct: null });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("shares the finalized mint snapshot with the price tick without asking for an index", async () => {
  vi.useFakeTimers(); vi.setSystemTime(at);
  vi.stubEnv("SOLANA_RPC_URL", "");
  const mint = "NV2RYH954cTJ3ckFUpvfqaQXU4ARqqDH3562nFSpump";
  const methods: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.startsWith("https://api.jup.ag/")) return Response.json({ outAmount: "20000000000", priceImpactPct: "0" });
    const body = JSON.parse(String(init.body));
    methods.push(body.method);
    expect(body.params).toEqual([mint, { encoding: "jsonParsed", commitment: "finalized" }]);
    return payload(18, parsed);
  });
  const response = await tick(new NextRequest("http://localhost/api/terminal/tick?mint=" + mint));
  expect(await response.json()).toMatchObject({ priceUsd: 5, source: "Jupiter · Solana" });
  vi.advanceTimersByTime(300);
  expect(await fetchSolanaMintOnChainIntel(mint)).toMatchObject({ ok: true, slot: 18 });
  expect(methods).toEqual(["getAccountInfo"]);
  vi.advanceTimersByTime(1700);
  await mintAccount(DEFAULT_SOLANA_RPC_FALLBACKS, mint);
  expect(methods).toEqual(["getAccountInfo", "getAccountInfo"]);
});

it("lets a short tick time out without cancelling a shared mint check", async () => {
  vi.useFakeTimers(); vi.setSystemTime(at);
  const rpc = vi.fn(() => new Promise<Response>(resolve => setTimeout(() => resolve(payload(12, parsed)), 3000)));
  vi.stubGlobal("fetch", rpc);
  const urls = ["https://slow.invalid"];
  const check = mintAccount(urls, SOL_MINT);
  const priceTick = mintAccount(urls, SOL_MINT, 2000);
  await vi.advanceTimersByTimeAsync(2000);
  expect((await priceTick).accountRes.ok).toBe(false);
  await vi.advanceTimersByTimeAsync(1000);
  expect((await check).accountRes.slot).toBe(12);
  expect(rpc).toHaveBeenCalledTimes(1);
});

it.each([403, 429])("honors Retry-After on %s for the indexed method only, then allows a fresh lookup", async status => {
  vi.useFakeTimers(); vi.setSystemTime(at);
  const endpoint = "https://provider-" + status + ".invalid";
  const urls = [endpoint, ...DEFAULT_SOLANA_RPC_FALLBACKS];
  const requests: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    expect(url).toBe(endpoint);
    const method = JSON.parse(String(init.body)).method;
    requests.push(method);
    if (method === "getAccountInfo") return payload(20, parsed);
    if (requests.length === 1) return new Response(null, { status, headers: { "Retry-After": "10" } });
    return payload(21, rows);
  });
  expect(await indexedAccounts(urls, mints[1])).toMatchObject({ ok: false, status });
  vi.advanceTimersByTime(9999);
  expect(await indexedAccounts(urls, mints[2])).toMatchObject({ ok: false, status });
  expect((await mintAccount(urls, mints[2])).accountRes.ok).toBe(true);
  vi.advanceTimersByTime(1);
  expect(await indexedAccounts(urls, mints[3])).toMatchObject({ ok: true, slot: 21 });
  expect(requests).toEqual(["getTokenLargestAccounts", "getAccountInfo", "getTokenLargestAccounts"]);
});

it("keeps the mint usable during an index outage and never exposes RPC errors or account credentials", async () => {
  vi.stubEnv("SOLANA_RPC_URL", "https://index.invalid/?key=test-secret");
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) =>
    JSON.parse(String(init.body)).method === "getAccountInfo" ? payload(20, parsed)
      : Response.json({ error: { code: 429, message: "test-secret" } }));
  const response = await fetchSolanaMintOnChainIntel(mints[4]);
  expect(response).toMatchObject({ ok: true, rpcStatus: "ok", largestAccountsStatus: "rate-limited",
    largestAccountsSlot: null, top10SupplyPct: null, rpcHost: "index.invalid" });
  expect(JSON.stringify(response)).not.toContain("test-secret");
});

it("returns 10+ accounts and computes raw shares before display rounding, with independent slots", async () => {
  vi.stubEnv("SOLANA_RPC_URL", "https://enabled.invalid");
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) =>
    JSON.parse(String(init.body)).method === "getAccountInfo" ? payload(25, parsed) : payload(24, rows));
  const data = await fetchSolanaMintOnChainIntel(mints[5]);
  expect(data).toMatchObject({ ok: true, slot: 25, largestAccountsSlot: 24, largestAccountsStatus: "ok",
    top5SupplyPct: 20, top10SupplyPct: 40 });
  expect(data.largestAccounts).toHaveLength(12);
  expect(supplyShares(rows.slice(0, 6), "1000000", 9)?.top10).toBeNull();
  expect(supplyShares([rows[0], rows[0]], "1000000", 9)).toBeNull();
  expect(supplyShares(rows, "1000", 9)).toBeNull();
  expect(supplyShares(rows, "1000000", 6)).toBeNull();
});

it("fails over getAccountInfo on denied requests and never infers a mint from a token account", async () => {
  const [a,b] = DEFAULT_SOLANA_RPC_FALLBACKS;
  const fetcher = vi.fn(async (url: string) => url === a ? new Response("denied", { status: 403 })
    : payload(26, { owner: TOKEN_PROGRAM_ID, data: { parsed: { type: "account", info: {} } } }));
  vi.stubEnv("SOLANA_RPC_URL", "");
  vi.stubGlobal("fetch", fetcher);
  expect(await fetchSolanaMintOnChainIntel(mints[6])).toMatchObject({ ok: false, top10SupplyPct: null });
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([a,b]);
});

it("distinguishes the CoinGecko fallback from RPC and rejects a different mint's holder list", async () => {
  vi.stubEnv("SOLANA_RPC_URL", ""); vi.stubEnv("COINGECKO_API_TIER", "pro"); vi.stubEnv("COINGECKO_API_KEY", "test");
  const stamp = new Date(Date.now() - 10000);
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith("/api/v3/key")) return usage();
    if (url.includes("/top_holders")) return Response.json({ data: { id: "solana_" + USDC_MINT, type: "top_holder",
      attributes: { last_updated_at: stamp.toISOString(), holders: [{ rank: 1, address: SOL_MINT, amount: 20, percentage: 20 }] } } });
    if (url.includes("/info")) return Response.json({ data: { attributes: { address: mints[7], holders: {
      last_updated: stamp.toISOString(), distribution_percentage: { top_10: "26.5" } } } } });
    if (init.method === "POST") return payload(123, parsed);
    return Response.json({ data: [] });
  });
  vi.stubGlobal("fetch", fetcher);
  const result = await intel(new NextRequest("http://localhost/api/solana-intel?mint=" + mints[7]));
  expect(await result.json()).toMatchObject({ coingecko: { top10HolderPct: 26.5, holderUpdatedAt: stamp.getTime(),
    source: "coingecko-pro" }, onChain: { top10SupplyPct: null, largestAccountsStatus: "not-configured" } });
  const req = (mint: string) => holders(new NextRequest("http://localhost/api/terminal/trades-holders?mint=" + mint));
  const [one, two] = await Promise.all([req(USDC_MINT), req(USDC_MINT)]);
  for (const res of [one, two]) expect(await res.json()).toMatchObject({ holderSource: "coingecko-pro",
    holderUpdatedAt: stamp.getTime(), holderSlot: null, holders: [{ address: SOL_MINT }] });
  expect(fetcher.mock.calls.filter(([url]) => url.includes("/top_holders"))).toHaveLength(1);
  expect(await (await req(mints[8])).json()).toMatchObject({ holders: [], holderSource: "fallback" });
});
