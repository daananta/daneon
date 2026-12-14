import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET } from "@/app/api/solana-wallet/route";
import { SOL_MINT, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, USDC_MINT } from "../solana-onchain";
import { buildLivePortfolioAnalytics } from "../portfolio-analytics";
import { PUBLIC_DRY_RUN_SIGNER } from "../jupiter-simulate";
import { fetchSolanaWalletPortfolio } from "../solana-wallet-rpc";

const readers = vi.hoisted(() => ({ kamino: vi.fn(), clmm: vi.fn() }));
vi.mock("../protocol-tx/kamino", () => ({ fetchKaminoUserPositions: readers.kamino }));
vi.mock("../protocol-tx/clmm", () => ({ fetchWalletClmmPositions: readers.clmm }));

const wallet = PUBLIC_DRY_RUN_SIGNER;
const owner = "https://rpc.example";
const result = (value: unknown, slot: number) =>
  Response.json({ jsonrpc: "2.0", id: 1, result: { context: { slot }, value } });
const account = (pubkey: string, amount: string, address = wallet) => ({
  pubkey,
  account: {
    owner: TOKEN_PROGRAM_ID,
    data: { parsed: { info: {
      owner: address, mint: USDC_MINT,
      tokenAmount: { amount, decimals: 6, uiAmount: 9_999_999 },
    } } },
  },
});

beforeEach(() => {
  readers.kamino.mockResolvedValue([]);
  readers.clmm.mockResolvedValue([]);
  vi.stubEnv("SOLANA_RPC_URL", owner);
  vi.stubEnv("COINGECKO_API_TIER", "public");
  vi.stubEnv("COINGECKO_API_KEY", "");
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("wallet RPC snapshots", () => {
  it("uses one complete node and raw token atoms, drops stale cache after a fill and never fabricates a peg", async () => {
    let slot = 80;
    const observed: number[] = [];
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (!init?.body) {
        return Response.json({ data: { attributes: { token_prices: {
          [USDC_MINT.toLowerCase()]: "1", [SOL_MINT]: "60",
        } } } });
      }
      const { method, params } = JSON.parse(String(init.body));
      observed.push(params.at(-1).minContextSlot ?? 0);
      const first = String(url).startsWith(owner);
      if (method === "getBalance") return result(first ? 999 : 1_000_000_001, slot);
      if (params[1].programId === TOKEN_2022_PROGRAM_ID) {
        return first ? new Response(null, { status: 429 }) : result([], slot);
      }
      return result([account(SOL_MINT, "1000001"), account(USDC_MINT, "2000002")], slot);
    });
    const portfolio = await fetchSolanaWalletPortfolio(wallet);
    expect(portfolio.solBalance).toBe(1.000000001);
    expect(portfolio.balanceSlot).toBe(80);
    expect(portfolio.holdings.find(h => h.mint === USDC_MINT)).toMatchObject({
      amount: 3.000003, amountRaw: "3000003", priceUsd: 0, valueUsd: 0,
    });
    expect(portfolio.totalValueUsd).toBe(60);
    expect(portfolio.unpricedCount).toBe(1);
    expect(buildLivePortfolioAnalytics(portfolio, {}, {}).totalEquityUsd).toBe(60);
    const hits = spy.mock.calls.length;
    await fetchSolanaWalletPortfolio(wallet, 80);
    expect(spy.mock.calls).toHaveLength(hits);
    await expect(fetchSolanaWalletPortfolio(wallet, 81)).rejects.toThrow("No complete");
    slot = 82;
    const fresh = await fetchSolanaWalletPortfolio(wallet, 81);
    expect(fresh.balanceSlot).toBe(82);
    expect(observed.slice(-6)).toEqual(Array(6).fill(81));
  });

  it.each([
    [account(USDC_MINT, "500", SOL_MINT)],
    [account(USDC_MINT, "1"), account(USDC_MINT, "2")],
    [account(USDC_MINT, "-1")],
    [account(USDC_MINT, "18446744073709551616")],
  ])("rejects malformed, duplicate and unrelated balances", async (...rows) => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_, init) => {
      const { method } = JSON.parse(String(init?.body));
      return result(method === "getBalance" ? 0 : rows, 90);
    });
    await expect(fetchSolanaWalletPortfolio(wallet, 90)).rejects.toThrow("No complete");
  });

  it("distinguishes a complete empty wallet from a partial RPC outage", async () => {
    let fail = true;
    const mock = vi.spyOn(globalThis, "fetch").mockImplementation(async (_, init) => {
      if (!init?.body) return Response.json({});
      const { method } = JSON.parse(String(init?.body));
      return result(method === "getBalance" ? (fail ? null : 0) : [], 100);
    });
    const get = (slot: string) => GET(new NextRequest(
      "http://localhost/api/solana-wallet?address=" + wallet + "&minContextSlot=" + slot,
    ));
    expect((await get("1.5")).status).toBe(400);
    expect(mock).not.toHaveBeenCalled();
    expect((await get("100")).status).toBe(502);
    fail = false;
    expect(await (await get("100")).json()).toMatchObject({ solBalance: 0, holdings: [], balanceSlot: 100 });
  });
});

it("keeps confirmed positions on a partial RPC scan without guessing total exposure", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + 60_000); // outside the previous fixture's 45s price TTL
  readers.kamino.mockResolvedValueOnce([{ id: "loan", kind: "lending-borrow", mint: USDC_MINT,
    valueUsd: -80, symbol: "USDC", amountUi: 80 }]);
  readers.clmm.mockRejectedValueOnce(new Error("timeout"));
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
    if (!init?.body) return Response.json({ data: { attributes: { token_prices: { [SOL_MINT]: "100" } } } });
    const { method } = JSON.parse(String(init.body));
    return result(method === "getBalance" ? 1_000_000_000 : [], 998);
  });
  const portfolio = await fetchSolanaWalletPortfolio(wallet, 998);
  expect(portfolio.defiIncomplete).toBe(true);
  expect(portfolio.defiPositions).toHaveLength(1);
  expect(buildLivePortfolioAnalytics(portfolio, {}, {})).toMatchObject({
    totalEquityUsd: 20, defiDebtUsd: 80, partial: true, riskLevel: "unknown", riskySharePct: null,
  });
});
