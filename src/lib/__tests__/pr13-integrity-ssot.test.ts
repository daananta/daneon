import { TooltipProvider } from "@radix-ui/react-tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PublicKey } from "@solana/web3.js";
import { NextRequest } from "next/server";
import { createElement, isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as wallet } from "@/app/api/solana-wallet/route";
import { GET as compare } from "@/app/api/terminal/compare/route";
import { GET as crossIntel } from "@/app/api/terminal/cross-intel/route";
import { GET as markets } from "@/app/api/terminal/markets/route";
import { GET as poolFull } from "@/app/api/terminal/pool-full/route";
import { GET as tick } from "@/app/api/terminal/tick/route";
import { GET as tradesHolders } from "@/app/api/terminal/trades-holders/route";
import { PanelRenderer } from "@/panels/PanelRenderer";
import { PortfolioPanel } from "@/panels/portfolio/PortfolioPanel";
import * as workbench from "@/store/workbenchStore";
import { WhalePanel, type WhalePanelProps } from "@/panels/whale/WhalePanel";
import { prepareUsdcBuy } from "@/terminal/swap-prefill";
import { DEFAULT_NODE_PARAMS } from "@/whiteboard/types";
import * as gecko from "../coingecko";
import { isStableMint, isStableSymbol } from "../execution-flow";
import { stepPriceUsd } from "../execution-step-metrics";
import { parseLocaleNumber } from "../format";
import { exportOrdersCsv } from "../orders-csv";
import { resetRateLimitStore } from "../rate-limit";
import {
  CANONICAL_SOLANA_MINTS, EURC_MINT, GOLD_RWA_MINTS, KNOWN_MINT_DECIMALS,
  KNOWN_SYMBOL_MINTS, LST_TO_UNDERLYING_MAP, NATIVE_SOLANA_LST_MINTS,
  SOL_MINT, TOKEN_PROGRAM_ID, USDC_MINT, USDY_MINT, USD_PEGGED_MINTS, USD_PEGGED_SYMBOLS,
} from "../solana-assets";
import * as chain from "../solana-onchain";
import { isValidSolanaPubkey, type SolanaWalletPortfolio } from "../solana-wallet-client";
import * as walletRpc from "../solana-wallet-rpc";
import { isStableAsset } from "../strategy-ir/assets";
import { JUP_MINT, JUP_POOL, PAXG_MINT, SOL_POOL, WIF_MINT, WIF_POOL } from "./helpers/pbt-strategy-ir-arbs";

const sol = { ...SOL_POOL, address: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE" };
const wif = { ...WIF_POOL, address: "EP2ib6dYdEeqD8MfE2ezHCxX3kP3K2eLKkirfPm5eyMx" };
const jup = { ...JUP_POOL, address: "8FnX3xo2yYw3EUE6w3nQA4GfXGS9wpK6oj3veJpbFzLo" };
const request = (path: string) => new NextRequest("http://localhost/api/terminal/" + path);
const publicSource = "geckoterminal-public" as const;
const poolJson = (address: string, baseMint: string, symbol: string, reserve = 200_000) => {
  const quoteMint = baseMint === USDC_MINT ? SOL_MINT : USDC_MINT;
  const token = (mint: string, symbol: string) => ({
    id: "solana_" + mint, type: "token", attributes: { symbol, address: mint, decimals: 1 },
  });
  return {
    data: {
      id: "solana_" + address, type: "pool",
      attributes: { address, base_token_price_usd: "2.5", reserve_in_usd: reserve,
        volume_usd: { h24: 40_000 }, transactions: { h24: { buys: 80, sells: 100 } } },
      relationships: {
        base_token: { data: { id: "solana_" + baseMint } },
        quote_token: { data: { id: "solana_" + quoteMint } },
        dex: { data: { id: "orca" } },
      },
    },
    included: [token(baseMint, symbol), token(quoteMint, quoteMint === USDC_MINT ? "USDC" : "SOL")],
  };
};

beforeEach(() => {
  resetRateLimitStore();
  gecko.clearCoinGeckoCachesForTest();
  vi.stubEnv("COINGECKO_API_TIER", "public");
  vi.stubEnv("SOLANA_RPC_URL", "");
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 503 })));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("Asset identity and units", () => {
  it("pins primary mints and precision without treating fiat or treasuries as a dollar", () => {
    expect([...USD_PEGGED_SYMBOLS].sort()).toEqual(["FDUSD", "PYUSD", "USDC", "USDG", "USDS", "USDT"]);
    expect(KNOWN_SYMBOL_MINTS.PAXG).toBe(PAXG_MINT);
    expect(KNOWN_SYMBOL_MINTS.WBTC).toBe("3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh");
    expect(GOLD_RWA_MINTS.size).toBe(2);
    expect(NATIVE_SOLANA_LST_MINTS.size).toBe(6);
    for (const sym of ["JITOSOL", "MSOL", "BSOL", "INF", "JUPSOL", "DSOL"]) {
      expect(LST_TO_UNDERLYING_MAP[sym]).toBe("SOL");
      expect(NATIVE_SOLANA_LST_MINTS.has(KNOWN_SYMBOL_MINTS[sym])).toBe(true);
    }
    for (const [sym, mints] of Object.entries(CANONICAL_SOLANA_MINTS)) {
      expect(mints.has(KNOWN_SYMBOL_MINTS[sym]), sym).toBe(true);
      for (const mint of mints) {
        expect(isValidSolanaPubkey(mint), sym).toBe(true);
        expect(KNOWN_MINT_DECIMALS[mint], sym).toBeTypeOf("number");
      }
    }
    expect(isStableAsset("USD")).toBe(true);
    for (const mint of [EURC_MINT, USDY_MINT]) {
      const symbol = mint === EURC_MINT ? "EURC" : "USDY";
      expect(USD_PEGGED_MINTS.has(mint)).toBe(false);
      expect(isStableMint(mint)).toBe(false);
      expect(isStableSymbol(symbol)).toBe(false);
      expect(isStableAsset(symbol)).toBe(false);
      expect(stepPriceUsd(mint, symbol, sol, new Map())).toBe(0);
      expect(stepPriceUsd(mint, symbol, { ...sol, baseMint: mint, priceUsd: 1.09 }, new Map())).toBe(1.09);
    }
  });

  it.each([
    ["1,000", "en", 1000], ["1,000", "vi", 1000], ["1,000.50", "en", 1000.5],
    [" $ 1,000.50 ", "vi", 1000.5], ["1,5", "en", 1.5], ["1,5", "vi", 1.5],
    ["0,125", "vi", 0.125], [" 1 234,5678 ₫", "vi", 1234.5678],
    ["-1,5", "en", null], ["1,2,3", "vi", null], ["", "en", null], ["$ ", "en", null],
    ["1,2345", "en", null], ["1.2.3", "vi", null], ["9".repeat(400), "en", null],
  ] as const)("parses %s in %s", (raw, locale, expected) => {
    expect(parseLocaleNumber(raw, locale)).toBe(expected);
  });

  it("requires opt-in before accepting negative inputs", () => {
    expect(parseLocaleNumber("-1,5", "vi", { allowNegative: true })).toBe(-1.5);
    expect(parseLocaleNumber("-1,000.5", "en", { allowNegative: true })).toBe(-1000.5);
  });

  it("converts USD to USDC within 50 bps, rounding down and checking final bounds", () => {
    const buy = (quotePriceUsd: number, amount = 100) => prepareUsdcBuy(
      { ...sol, quotePriceUsd }, sol.address, SOL_MINT, amount, sol.observation!.observedAt,
    );
    expect(buy(0.9999)?.amountUsdc).toBe(100.010001);
    expect(buy(0.995)?.amountUsdc).toBe(100.502512);
    expect(buy(1.005)?.amountUsdc).toBe(99.502487);
    for (const price of [0.98, 0.99499, 1.00501, NaN, Infinity]) expect(buy(price)).toBeNull();
    expect(buy(1.001, 1)).toBeNull();
    expect(buy(0.9999, 1_000_000)).toBeNull();
  });

  it("escapes delimiters and spreadsheet prefixes in both CSV headers and data", () => {
    const csv = exportOrdersCsv(["=SUM(A1)", 'a,"b"', "\troute"], [["\rtext", "  +1", "-2.40"]]);
    expect(csv).toBe('"\u0027=SUM(A1)","a,""b""","\u0027\troute"\n"\u0027\rtext","\u0027  +1","-2.40"');
  });
});

it("excludes a recognized LP receipt from the live panel's missing-price count and rows", () => {
  const state = { ...workbench.useWorkbenchStore.getInitialState(), tradingMode: "real" as const };
  vi.spyOn(workbench, "useWorkbenchStore").mockImplementation(select => select(state));
  const receipt = { mint: jup.address, amount: 1, symbol: "RECEIPT", name: "LP receipt",
    decimals: 0, priceUsd: 0, valueUsd: 0, tokenProgram: "spl-token" as const };
  const portfolio: SolanaWalletPortfolio = {
    address: wif.address, solBalance: 0, solPriceUsd: 100, totalValueUsd: 0, tokenCount: 1,
    token2022Count: 0, rpcSource: "fixture", fetchedAt: new Date().toISOString(),
    holdings: [receipt], unpricedCount: 1,
    defiPositions: [{ id: "lp", kind: "clmm-lp", protocol: "orca", protocolLabel: "Orca",
      symbol: "SOL/USDC", label: "Orca LP", mint: receipt.mint, positionAddress: sol.address,
      solscanUrl: "", amountUi: 1, valueUsd: 25 }],
  };
  const render = (walletPortfolio: SolanaWalletPortfolio) => renderToStaticMarkup(createElement(PortfolioPanel, {
    pools: [], walletAddress: walletPortfolio.address, walletPortfolio, walletMode: "watch",
    onOpenPoolChart: vi.fn(), onOpenWalletConnect: vi.fn(), onRunAiPrompt: vi.fn(),
  }));
  const complete = render(portfolio);
  expect(complete).toContain("Orca LP");
  expect(complete).not.toMatch(/holding excluded|Unpriced|Incomplete|Partial|RECEIPT/);
  const partial = render({ ...portfolio, tokenCount: 2, unpricedCount: 2, holdings: [
    receipt, { ...receipt, mint: WIF_MINT, symbol: "MISSING", name: "Other token" },
  ] });
  expect(partial).toContain("1 holding excluded");
  expect(partial).toContain("MISSING");
  expect(partial).not.toContain("RECEIPT");
});

describe("Whale panel and cross-intel", () => {
  it("renders /whale $WIF without leaking the selected SOL pool into its query or price", () => {
    const element = PanelRenderer({
      node: { kind: "whale-catalyst", id: "w", title: "WIF", params: DEFAULT_NODE_PARAMS,
        poolAddress: sol.address, whaleConfig: { symbol: "WIF" } },
      pool: sol, allPools: [sol], mode: "dock", onUpdateNode: vi.fn(),
    });
    if (!isValidElement<WhalePanelProps>(element)) throw new Error("Expected a whale panel");
    expect(element.props.symbol).toBe("WIF");
    expect(element.props.poolAddress).toBeFalsy();
    expect(element.props.mint).toBeFalsy();
    const client = new QueryClient();
    const html = renderToStaticMarkup(createElement(QueryClientProvider, { client },
      createElement(TooltipProvider, null, createElement(WhalePanel, { ...element.props, fallbackPool: sol }))));
    expect(html).toContain('data-cross-intel-node="symbol=WIF"');
    expect(html).not.toContain("SOL / USDC");
    expect(html).not.toContain(sol.address);
    expect(html).not.toContain(SOL_MINT);
    client.clear();
  });

  it("rejects unrelated search hits instead of returning SOL for a non-SOL mint or symbol", async () => {
    const search = vi.spyOn(gecko, "fetchSolanaPools").mockResolvedValue({ pools: [sol], source: publicSource });
    const mint = KNOWN_SYMBOL_MINTS.MEW;
    for (const query of ["mint=" + mint + "&symbol=SOL", "symbol=MEW"]) {
      const res = await crossIntel(request("cross-intel?" + query));
      expect(res.status).toBe(404);
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
    expect(search).toHaveBeenCalledWith(mint, "top-solana");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("checks conflicting mint hints for concurrent callers and cache hits sharing a pool", async () => {
    const provider = vi.fn(async (url: string) => {
      if (url.includes("?include=")) return Response.json(poolJson(sol.address, SOL_MINT, "SOL"));
      if (url.includes("/info")) return Response.json({ data: { attributes: {
        address: WIF_MINT, gt_score: 99, coingecko_coin_id: "dogwifcoin",
      } } });
      return Response.json({ data: [] });
    });
    vi.stubGlobal("fetch", provider);
    const run = (mint: string, symbol: string) =>
      crossIntel(request(`cross-intel?pool=${sol.address}&mint=${mint}&symbol=${symbol}`));
    // The caller that starts shared work has the wrong mint. It cannot taint the other caller.
    const [conflict, ok] = await Promise.all([run(WIF_MINT, "SOL"), run(SOL_MINT, "WIF")]);
    expect(await ok.json()).toMatchObject({ baseMint: SOL_MINT, baseSymbol: "SOL", tapeSummary: { gtScore: null } });
    expect(conflict.status).toBe(400);
    expect(conflict.headers.get("cache-control")).toBe("no-store");
    expect((await run(WIF_MINT, "WIF")).status).toBe(400);
    expect((await run(SOL_MINT, "JUP")).status).toBe(200);
    expect(provider).toHaveBeenCalledTimes(4);
  });

  it("uses only verified token info before fetching coin details and reuses the canonical result", async () => {
    const search = vi.spyOn(gecko, "fetchSolanaPools").mockResolvedValue({ pools: [sol, wif], source: publicSource });
    const provider = vi.fn(async (url: string) => {
      if (url.includes("?include=")) return Response.json(poolJson(wif.address, WIF_MINT, "WIF"));
      if (url.includes("/info")) return Response.json({ data: { attributes: {
        address: WIF_MINT, coingecko_coin_id: "dogwifcoin", gt_score: 75,
      } } });
      if (url.includes("/coins/dogwifcoin?")) return Response.json({ sentiment_votes_up_percentage: 62 });
      return Response.json({ data: [] });
    });
    vi.stubGlobal("fetch", provider);
    const query = "cross-intel?mint=" + WIF_MINT;
    const res = await crossIntel(request(query + "&symbol=OTHER"));
    expect(await res.json()).toMatchObject({ baseMint: WIF_MINT, baseSymbol: "WIF",
      tapeSummary: { gtScore: 75, sentimentUpPct: 62 } });
    expect((await crossIntel(request(query + "&symbol=SOL"))).status).toBe(200);
    expect(search).toHaveBeenCalledTimes(1);
    expect((await crossIntel(request("cross-intel?symbol=WIF"))).status).toBe(200);
    expect(provider).toHaveBeenCalledTimes(5);
  });

  it("discards a mismatched initial token record, even when it supplies a coin id", async () => {
    const mint = KNOWN_SYMBOL_MINTS.BONK;
    const pool = { ...sol, address: KNOWN_SYMBOL_MINTS.RAY, baseMint: mint, baseSymbol: "BONK" };
    vi.spyOn(gecko, "fetchSolanaPools").mockResolvedValue({ pools: [pool], source: publicSource });
    const provider = vi.fn(async (url: string) => {
      if (url.includes("?include=")) return Response.json(poolJson(pool.address, mint, "BONK"));
      if (url.endsWith("/info")) return Response.json({ data: { attributes: {
        address: WIF_MINT, gt_score: 99, coingecko_coin_id: "dogwifcoin", holders: { count: 500 },
      } } });
      return Response.json({ data: [] });
    });
    vi.stubGlobal("fetch", provider);
    const res = await crossIntel(request("cross-intel?mint=" + mint));
    expect(await res.json()).toMatchObject({ baseMint: mint, tapeSummary: { gtScore: null, holdersCount: null } });
    expect(provider.mock.calls.some(([url]) => url.includes("/coins/"))).toBe(false);
  });

  it("does not cache a degraded result", async () => {
    const search = vi.spyOn(gecko, "fetchSolanaPools").mockResolvedValue({ pools: [jup], source: publicSource });
    const query = request("cross-intel?mint=" + JUP_MINT);
    for (let i = 0; i < 2; i++) {
      const res = await crossIntel(query);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(await res.json()).toMatchObject({ source: "fallback" });
    }
    expect(search).toHaveBeenCalledTimes(2);
  });
});

describe("Tick identity and shared prices", () => {
  it("resolves pool before symbol and cannot replace SOL decimals with provider metadata", async () => {
    const provider = vi.fn(async (url: string) => url.includes("api.jup.ag")
      ? Response.json({ outAmount: "2000000000", priceImpactPct: "0" })
      : Response.json(poolJson(sol.address, SOL_MINT, "SOL")));
    vi.stubGlobal("fetch", provider);
    const discovery = await tick(request("tick?pool=" + sol.address + "&symbol=BONK"));
    expect(await discovery.json()).toMatchObject({ source: "GeckoTerminal", priceUsd: 2.5 });
    expect(provider.mock.calls[0][0]).toContain("/pools/" + sol.address);
    const price = await tick(request("tick?mint=" + SOL_MINT));
    expect(await price.json()).toMatchObject({ source: "Jupiter · Solana", priceUsd: 50 });
    expect(provider.mock.calls[1][0]).toContain("outputMint=" + SOL_MINT);
  });

  it("only trusts finalized mint precision for an unknown token", async () => {
    const mint = "NV2RYH954cTJ3ckFUpvfqaQXU4ARqqDH3562nFSpump";
    const provider = vi.fn(async (url: string, init: RequestInit) => {
      if (init.method === "POST") return Response.json({ result: { context: { slot: 19 }, value: {
        owner: TOKEN_PROGRAM_ID, data: { parsed: { type: "mint", info: { isInitialized: true, decimals: 6 } } },
      } } });
      if (url.includes("api.jup.ag")) return Response.json({ outAmount: "5000000" });
      return Response.json(poolJson(jup.address, mint, "PUNCH"));
    });
    vi.stubGlobal("fetch", provider);
    expect((await tick(request("tick?pool=" + jup.address))).status).toBe(200);
    const res = await tick(request("tick?mint=" + mint));
    expect(await res.json()).toMatchObject({ priceUsd: 20 });
    expect(provider.mock.calls.some(([, init]) => String(init.body).includes("getAccountInfo"))).toBe(true);
  });

  it("never uses a pool price as USDC, including when the mint was initially unknown", async () => {
    const provider = vi.fn(async () => Response.json(poolJson(wif.address, USDC_MINT, "USDC")));
    vi.stubGlobal("fetch", provider);
    for (const query of ["pool=" + wif.address, "mint=" + USDC_MINT, "pool=" + sol.address + "&mint=" + USDC_MINT]) {
      const res = await tick(request("tick?" + query));
      expect(await res.json()).toMatchObject({ source: "USDC Peg", priceUsd: 1 });
    }
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it("uses only a healthy pool at the reserve boundary for mint-wide fallback", async () => {
    const mint = KNOWN_SYMBOL_MINTS.RAY;
    const healthy = KNOWN_SYMBOL_MINTS.BSOL, spoof = KNOWN_SYMBOL_MINTS.INF;
    const provider = vi.fn(async (url: string) => {
      if (url.includes("api.jup.ag")) return new Response(null, { status: 400 });
      return Response.json(url.includes(healthy)
        ? poolJson(healthy, mint, "RAY", 50_000)
        : poolJson(spoof, mint, "SOL", 500_000));
    });
    vi.stubGlobal("fetch", provider);
    for (const address of [healthy, spoof]) {
      expect((await tick(request("tick?pool=" + address))).status).toBe(200);
    }
    expect((await tick(request("tick?mint=" + mint))).status).toBe(200);
    expect(provider.mock.calls.at(-1)?.[0]).toContain("/pools/" + healthy);
  });

  it("stops using a previously healthy pool after its reserves fall below the threshold", async () => {
    const mint = KNOWN_SYMBOL_MINTS.ORCA;
    const address = KNOWN_SYMBOL_MINTS.DSOL;
    let reads = 0;
    vi.stubGlobal("fetch", async (url: string) => url.includes("api.jup.ag")
      ? new Response(null, { status: 400 })
      : Response.json(poolJson(address, mint, "ORCA", ++reads === 1 ? 90_000 : 49_999)));
    expect((await tick(request("tick?pool=" + address))).status).toBe(200);
    for (let i = 0; i < 2; i++) expect((await tick(request("tick?mint=" + mint))).status).toBe(502);
    expect(reads).toBe(2);
  });

  it("preserves running work at capacity and allows another caller to join it", async () => {
    const addresses = Array.from({ length: 65 }, (_, i) => new PublicKey(Buffer.alloc(32, i + 1)).toBase58());
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    const provider = vi.fn(async (url: string) => {
      await blocked;
      return Response.json(poolJson(new URL(url).pathname.split("/").at(-1)!, SOL_MINT, "SOL", 1000));
    });
    vi.stubGlobal("fetch", provider);
    const run = (address: string) => tick(request("tick?pool=" + address));
    const active = addresses.slice(0, 64).map(run);
    const overload = run(addresses[64]);
    const shared = run(addresses[0]);
    release();
    const busy = await overload;
    expect(busy.status).toBe(503);
    expect(busy.headers.get("retry-after")).toBeTruthy();
    expect(busy.headers.get("cache-control")).toBe("no-store");
    const all = await Promise.all([...active, shared]);
    expect(all.every(res => res.status === 200)).toBe(true);
    expect(provider).toHaveBeenCalledTimes(64);
    expect((await run(addresses[64])).status).toBe(200);
  });

  it("isolates a thin pool and rejects an address mismatch before learning the mint", async () => {
    const address = KNOWN_SYMBOL_MINTS.PYTH;
    const provider = vi.fn(async (url: string) => url.includes("api.jup.ag")
      ? new Response(null, { status: 400 })
      : Response.json(poolJson(address, JUP_MINT, "JUP", 49_999)));
    vi.stubGlobal("fetch", provider);
    expect((await tick(request("tick?pool=" + WIF_MINT))).status).toBe(502);
    expect((await tick(request("tick?pool=" + address + "&mint=" + JUP_MINT))).status).toBe(200);
    expect((await tick(request("tick?mint=" + JUP_MINT))).status).toBe(502);
    expect(provider.mock.calls.filter(([url]) => url.includes("/pools/"))).toHaveLength(2);
  });
});

describe("Exact market lookup and provider validation", () => {
  it("coalesces reordered symbols on the same comparison and exposes the source", async () => {
    const search = vi.spyOn(gecko, "fetchSolanaPools").mockResolvedValue({
      pools: [sol, jup], source: "coingecko-pro",
    });
    vi.spyOn(chain, "fetchSolanaMintOnChainIntel").mockRejectedValue(new Error("No RPC"));
    const run = (symbols: string) => compare(request("compare?symbols=" + symbols));
    for (const res of await Promise.all([run("sol,JUP,SOL"), run("JUP,SOL")])) {
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ source: "coingecko-pro",
        items: [{ pool: { baseMint: JUP_MINT } }, { pool: { baseMint: SOL_MINT } }] });
    }
    expect((await run("SOL,JUP")).status).toBe(200);
    expect(search).toHaveBeenCalledTimes(2);
  });

  it("rejects single characters and never caches empty or fuzzy comparison matches", async () => {
    const search = vi.spyOn(gecko, "fetchSolanaPools").mockResolvedValue({ pools: [sol], source: publicSource });
    expect((await compare(request("compare?symbols=S"))).status).toBe(400);
    expect((await markets(request("markets?resolveSymbol=S"))).status).toBe(400);
    for (let i = 0; i < 2; i++) {
      const res = await compare(request("compare?symbols=SO"));
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(await res.json()).toMatchObject({ items: [], source: "fallback" });
    }
    expect(search).toHaveBeenCalledTimes(2);
    const missing = await markets(request("markets?resolveSymbol=SO"));
    expect(missing.headers.get("cache-control")).toBe("no-store");
    expect((await missing.json()).resolvedPool).toBeNull();
    search.mockResolvedValue({ pools: [sol], source: "fallback" });
    const fallback = await markets(request("markets?resolveSymbol=SOL"));
    expect(fallback.headers.get("cache-control")).toBe("no-store");
    expect((await fallback.json()).resolvedPool).toBeNull();
    search.mockRejectedValue(new Error("https://rpc.example/?token=PRIVATE"));
    const failed = await markets(request("markets?resolveSymbol=SOL"));
    expect(failed.status).toBe(502);
    expect(await failed.text()).not.toContain("PRIVATE");
  });

  it.each(["solana", "wrapped-solana"])("rejects %s on a non-SOL mint before coin lookup", async id => {
    const pool = poolJson(wif.address, WIF_MINT, "WIF");
    const early = id === "solana";
    if (early) Object.assign(pool.included[0].attributes, { coingecko_coin_id: id });
    const provider = vi.fn(async (url: string) => url.includes("/info")
      ? Response.json({ data: { attributes: { address: WIF_MINT, coingecko_coin_id: id } } })
      : Response.json(pool));
    vi.stubGlobal("fetch", provider);
    const res = await poolFull(request("pool-full?pool=" + wif.address));
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ error: "Token identifier conflicts with SOL mint" });
    expect(provider.mock.calls.some(([url]) => url.includes("/coins/"))).toBe(false);
  });

  it("checks related pool pubkeys and duplicate token ids before using prices for holder balances", async () => {
    const good = poolJson(jup.address, JUP_MINT, "JUP");
    const bad = poolJson("POOL_A", JUP_MINT, "JUP");
    const poisoned = poolJson(sol.address, SOL_MINT, "SOL");
    vi.stubEnv("COINGECKO_API_TIER", "pro");
    vi.stubEnv("COINGECKO_API_KEY", "fixture");
    const stamp = new Date(Date.now() - 1000).toISOString();
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.endsWith("/key")) return Response.json({
        monthly_call_credit: 500000, current_total_monthly_calls: 1, current_remaining_monthly_calls: 499999,
      });
      const isJup = url.includes(JUP_MINT);
      if (url.includes("/top_holders")) return Response.json({ data: [null, {
        id: "solana_" + (isJup ? JUP_MINT : SOL_MINT), type: "top_holder", attributes: {
          last_updated_at: stamp, holders: [null, ...[1, -1, 0, 1.5].map(rank => ({ rank, address: WIF_MINT, amount: 4 }))],
        },
      }] });
      return Response.json(isJup ? { data: [null, good.data, bad.data], included: good.included }
        : { data: [poisoned.data], included: [...poisoned.included, poisoned.included[0]] });
    });
    const load = async (mint: string) => (await tradesHolders(request("trades-holders?mint=" + mint))).json();
    const result = await load(JUP_MINT);
    expect(result.relatedPools).toMatchObject([{ address: jup.address }]);
    expect(result.holderUpdatedAt).toBe(Date.parse(stamp));
    expect(result.holders).toMatchObject([{ rank: 1, valueUsd: 10 }, { rank: null }, { rank: null }, { rank: null }]);
    const rejected = await load(SOL_MINT);
    expect(rejected.relatedPools).toEqual([]);
    expect(rejected.holders[0].valueUsd).toBeNull();
  });

  it("rejects stale and mismatched holder records in array responses", async () => {
    vi.stubEnv("COINGECKO_API_TIER", "pro");
    vi.stubEnv("COINGECKO_API_KEY", "fixture");
    vi.spyOn(chain, "fetchSolanaMintOnChainIntel").mockRejectedValue(new Error("Unavailable"));
    for (const [mint, age] of [[SOL_MINT, 1_000], [WIF_MINT, 86_400_000]] as const) {
      vi.stubGlobal("fetch", async (url: string) => {
        if (url.endsWith("/key")) return Response.json({
          monthly_call_credit: 500000, current_total_monthly_calls: 1, current_remaining_monthly_calls: 499999,
        });
        return Response.json({ data: url.includes("/top_holders") ? [{
          id: "solana_" + mint, type: "top_holder", attributes: {
            last_updated_at: new Date(Date.now() - age).toISOString(), address: JUP_MINT, amount: 30,
          },
        }] : [] });
      });
      const res = await tradesHolders(request("trades-holders?mint=" + WIF_MINT));
      expect(await res.json()).toMatchObject({ holders: [], holderSource: "fallback" });
    }
  });

  it("distinguishes absent SNS records from RPC errors or a forged program owner", async () => {
    const snapshot = vi.spyOn(walletRpc, "fetchSolanaWalletPortfolio").mockResolvedValue({
      address: WIF_MINT, solBalance: 0, solPriceUsd: 0, totalValueUsd: 0, tokenCount: 0, token2022Count: 0,
      holdings: [], rpcSource: "fixture", fetchedAt: new Date().toISOString(),
    });
    const run = () => wallet(new NextRequest("http://localhost/api/solana-wallet?address=example.sol"));
    expect((await run()).status).toBe(502);
    vi.stubGlobal("fetch", async () => Response.json({ result: { value: null } }));
    expect((await run()).status).toBe(404);
    const bytes = Buffer.alloc(96);
    new PublicKey(WIF_MINT).toBuffer().copy(bytes, 32);
    const account = (owner: string) => async () => Response.json({ result: { value: {
      owner, data: [bytes.toString("base64"), "base64"],
    } } });
    vi.stubGlobal("fetch", account(TOKEN_PROGRAM_ID));
    const res = await run();
    expect(res.status).toBe(502);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(snapshot).not.toHaveBeenCalled();
    vi.stubGlobal("fetch", account("namesLPneVptA9Z5rqUDD9tMTWEJwofgaYwp8cawRkX"));
    const ok = await run();
    expect(await ok.json()).toMatchObject({ snsDomain: "example.sol", address: WIF_MINT });
    expect(snapshot).toHaveBeenCalledWith(WIF_MINT, 0);
  });
});
