import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runAgentGenUi } from "../agent-genui";
import * as cg from "../coingecko";
import { AgentToolRunner, cachePools, poolMetadataCache, selectBestPoolForSymbol } from "../genui/tools";
import * as market from "../market-risk/provider";
import * as solana from "../solana-onchain";
import { pool } from "./fixtures/punch-order-sizes.json";
import capture from "../replay/punch-market.json";
import recorded from "./fixtures/assistant-deepseek.json";
import { SOL_POOL } from "./helpers/pbt-strategy-ir-arbs";

const punch = { ...SOL_POOL, address: pool.address, name: "PUNCH / SOL", dexId: "pumpswap", dexName: pool.dex,
  baseMint: pool.baseMint, baseSymbol: "PUNCH", quoteMint: pool.quoteMint, quoteSymbol: "SOL",
  priceUsd: 0.00265, reserveUsd: pool.liquidityUsd, volume24hUsd: pool.volume24hUsd };
const request = { activePoolAddress: punch.address, locale: "en" as const, currentGraph: { nodes: [], edges: [] } };
const { entry, exit } = capture.orders[2];
const now = Date.parse(capture.asOf);

// The fixture stores the real route, raw amounts, threshold, slot and timestamp.
// Reconstruct the display-only fields required by the app's quote bundle.
function bundle(q: typeof entry): solana.JupiterLiveQuoteBundle {
  const inAmountUi = Number(q.inAmount) / 1e6;
  const outAmountUi = Number(q.outAmount) / 1e6;
  return {
    fetchedAt: q.fetchedAt, comparisonCurve: [],
    quote: { ...q, network: "solana", observedAt: Date.parse(q.fetchedAt), inputDecimals: 6, source: "jupiter-live", inAmountUi, outAmountUi,
      amountUsd: q.inputMint === solana.USDC_MINT ? inAmountUi : outAmountUi,
      effectivePriceUsd: q.inputMint === solana.USDC_MINT ? inAmountUi / outAmountUi : outAmountUi / inAmountUi,
      jupiterPriceImpactPct: q.priceImpactPct, singlePoolImpactPct: 0,
      swapUsdValue: null, slippageSavingsPct: 0, slippageSavingsUsd: 0,
      dexLabels: q.routePlan.map(h => h.dexLabel), verdict: "Clean Direct Fill", verdictDetail: "", timeTakenMs: null },
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  vi.stubEnv("LLM_API_KEY", "");
  vi.stubEnv("DEEPSEEK_API_KEY", "");
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({}, { status: 503 })));
  poolMetadataCache.clear();
  cachePools([SOL_POOL, punch]);
  vi.spyOn(market, "selectedEvidence").mockResolvedValue(capture.selected as market.SelectedEvidence);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  poolMetadataCache.clear();
});

it("uses the exact reverse amount and warns on CoinGecko activity despite a low round-trip quote", async () => {
  const quote = vi.spyOn(solana, "fetchJupiterDirectSwapQuote")
    .mockResolvedValueOnce(bundle(entry)).mockResolvedValueOnce(bundle(exit));
  const ask = await runAgentGenUi({ ...request, locale: "vi", prompt: "Nếu tôi bán ngay sau khi mua thì mất bao nhiêu?" });
  expect(ask.reply).toContain("USDC");
  expect(ask.toolTrace).toEqual([]);
  const r = await runAgentGenUi({ ...request, sessionId: ask.sessionId, prompt: "200 USDC" });
  expect(r.action).toBe("reply");
  expect(r.nextGraph).toEqual(request.currentGraph);
  expect(quote).toHaveBeenCalledTimes(2);
  expect(quote.mock.calls[1][0]).toMatchObject({ inputMint: pool.baseMint, amountRaw: entry.outAmount, outputMint: solana.USDC_MINT });
  expect(market.selectedEvidence).toHaveBeenCalledWith({ address: pool.address, base: pool.baseMint, quote: pool.quoteMint });
  for (const phrase of ["198.808752", "−1.191248", "−0.60%", "3 flagged trades in a sample of 300", "-54.75%", "Top 10 · PUNCH 16.76%", "CoinGecko Pro", "Buy vs pool", "excluding network fees", pool.baseMint])
    expect(r.reply).toContain(phrase);
  expect(fetch).not.toHaveBeenCalled();
});

it.each(["wrong entry", "wrong exit", "expired entry", "expired exit", "no exit"] as const)("will not report a round trip on %s", async defect => {
  const buy = bundle(entry);
  const sell = bundle(exit);
  if (defect === "wrong entry") buy.quote.outputMint = solana.SOL_MINT;
  if (defect === "wrong exit") sell.quote.inAmount = String(BigInt(entry.outAmount) - BigInt(1));
  if (defect === "expired entry") buy.fetchedAt = new Date(now - 61_000).toISOString();
  if (defect === "expired exit") sell.fetchedAt = new Date(now - 61_000).toISOString();
  const quote = vi.spyOn(solana, "fetchJupiterDirectSwapQuote").mockResolvedValueOnce(buy);
  if (defect === "no exit") quote.mockRejectedValueOnce(new Error("no reverse route"));
  else quote.mockResolvedValueOnce(sell);
  const r = await runAgentGenUi({ ...request, prompt: "Round trip cost for 200 USDC?" });
  if (defect === "expired entry" || defect === "wrong entry") expect(quote).toHaveBeenCalledOnce();
  expect(r.reply).toContain("Exit cost unknown");
  expect(r.reply).not.toContain("198.808752");
  expect(r.reply).toContain("3 flagged");
});

it("does not round the quote up to $50 and explicitly identifies partial evidence", async () => {
  vi.mocked(market.selectedEvidence).mockRejectedValue(new Error("503"));
  const quote = vi.spyOn(solana, "fetchJupiterDirectSwapQuote").mockRejectedValue(new Error("429"));
  const small = await runAgentGenUi({ ...request, prompt: "Liquidity for $2.50?" });
  expect(quote.mock.calls[0][0].amountRaw).toBe("2500000");
  expect(small.reply).toMatch(/Exit cost unknown.*\nMarket coverage is partial/);
  const large = await runAgentGenUi({ ...request, locale: "vi", prompt: "Thanh khoản hiện tại có phù hợp với lệnh 2.000 USD không?" });
  expect(quote.mock.calls[1][0].amountRaw).toBe("2000000000");
  expect(large.reply).toContain("Chưa tính được");
});

it("blocks stale results and ambiguous tickers on either ordering, filters out wrong mints when comparing pools", async () => {
  const clone = { ...punch, address: "other", baseMint: "othermint", dexName: "other token" };
  const another = { ...punch, address: "same-mint-pool", dexName: "Same mint" };
  const search = vi.spyOn(cg, "fetchSolanaPools");
  for (const pools of [[punch, clone], [clone, punch]]) {
    expect(selectBestPoolForSymbol(pools, "PUNCH")).toBeNull();
    search.mockResolvedValue({ pools, source: "coingecko-pro" });
    const r = await runAgentGenUi({ ...request, activePoolAddress: SOL_POOL.address, prompt: "Tôi muốn mua 100 USDC token PUNCH." });
    expect(r.reply).toContain("Multiple mints");
    expect(r.toolTrace.map(s => s.tool)).toEqual(["search_coingecko_pools"]);
  }
  search.mockResolvedValue({ pools: [punch], stale: true, source: "coingecko-pro" });
  const rejected = await runAgentGenUi({ ...request, activePoolAddress: SOL_POOL.address, prompt: "Buy $100 PUNCH" });
  expect(rejected.action).toBe("reply");
  expect(rejected.reply).toContain("PUNCH");
  search.mockResolvedValue({ pools: [clone, another, punch], source: "coingecko-pro" });
  const compare = await runAgentGenUi({ ...request, prompt: "Compare pools for PUNCH" });
  expect(compare.reply).toContain("Same mint");
  expect(compare.reply).not.toContain("other token");
  expect(market.selectedEvidence).not.toHaveBeenCalled();
});

it("reports missing RPC checks and never certifies the token or creates a buy when RPC fails", async () => {
  const rpc = vi.spyOn(AgentToolRunner.prototype, "inspectTokenAndOnChainRisk").mockRejectedValue(new Error("offline"));
  const risk = await runAgentGenUi({ ...request, locale: "vi", prompt: "Token này có dấu hiệu lừa đảo không?" });
  expect(risk.reply).toMatch(/giao dịch bị gắn cờ.*\nThiếu kiểm tra mint qua RPC.*\n.*không chứng minh/);
  expect(rpc.mock.calls[0][0]).toMatchObject({ mint: pool.baseMint });
  vi.spyOn(cg, "fetchSolanaPools").mockResolvedValue({ pools: [punch], source: "coingecko-pro" });
  vi.spyOn(AgentToolRunner.prototype, "analyzeOhlcvVolatility90d").mockRejectedValue(new Error("offline"));
  const quote = vi.spyOn(solana, "fetchJupiterDirectSwapQuote").mockResolvedValue(bundle(entry));
  const buy = await runAgentGenUi({ ...request, activePoolAddress: SOL_POOL.address, prompt: "Buy 200 USDC of PUNCH" });
  expect(buy.reply).toMatch(/RPC.*PUNCH/);
  expect(quote.mock.calls[0][0]).toMatchObject({ outputMint: pool.baseMint, amountRaw: "200000000" });
  expect(buy.action).toBe("reply");
  expect(buy.mathAudit).toBeNull();
});

it("scopes the concentration label to wrapped SOL and shows mixed public and Pro sources", async () => {
  const data = structuredClone(capture.selected) as market.SelectedEvidence;
  data.pool = { ...data.pool, address: SOL_POOL.address, base: SOL_POOL.baseMint, quote: SOL_POOL.quoteMint,
    source: "geckoterminal-public" };
  data.holders = { ...data.holders!, top10: 60 };
  data.tape = null;
  vi.mocked(market.selectedEvidence).mockResolvedValue(data);
  const r = await runAgentGenUi({ ...request, activePoolAddress: SOL_POOL.address, prompt: "Check this pool" });
  expect(r.reply).toContain("GeckoTerminal / CoinGecko Pro");
  expect(r.reply).toContain("Top 10 · wSOL 60.00%");
  expect(r.reply).not.toContain("flagged trades");
  expect(r.reply).toContain("partial");
});

it("queries only BONK for a scoped buy on a SOL chart and stops if the token is unavailable", async () => {
  const search = vi.spyOn(cg, "fetchSolanaPools").mockResolvedValue({ pools: [], source: "coingecko-pro" });
  const quote = vi.spyOn(solana, "fetchJupiterDirectSwapQuote");
  const r = await runAgentGenUi({ ...request, activePoolAddress: SOL_POOL.address, prompt: recorded[9].prompt });
  expect(search).toHaveBeenCalledOnce();
  expect(search.mock.calls[0][0]).toBe("BONK");
  expect(r.action).toBe("reply");
  expect(r.reply).toContain("BONK");
  expect(quote).not.toHaveBeenCalled();
  expect(r.nextGraph).toEqual(request.currentGraph);
});

it("builds a real 50/50 model with both fixture prices and no unrelated quote calls", async () => {
  const bonk = { ...SOL_POOL, address: "pool-bonk", baseSymbol: "BONK", name: "BONK / USDC",
    baseMint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", priceUsd: 0.00001 };
  const search = vi.spyOn(cg, "fetchSolanaPools").mockResolvedValue({ pools: [bonk], source: "coingecko-pro" });
  const r = await runAgentGenUi({ ...request, activePoolAddress: SOL_POOL.address,
    prompt: "Tôi có 500 USDC, chia đều SOL và BONK, không sử dụng đòn bẩy." });
  expect(search).toHaveBeenCalledOnce();
  expect(search.mock.calls[0][0]).toBe("BONK");
  expect(r.reply).toMatch(/50% Spot SOL.*50% Spot BONK/);
  expect(r.mathAudit?.verified).toBe(true);
  expect(fetch).not.toHaveBeenCalled();
});

it("computes drawdown from observed closes only and treats stale OHLCV as unavailable", async () => {
  const candles = [100, 120, 90, 96].map((close, i) => ({
    close, high: close, low: close, open: close, volume: 1, dateLabel: String(i), timestamp: (Math.floor(now / 86_400_000) - (4 - i)) * 86_400,
  }));
  const history = vi.spyOn(cg, "fetchPoolOhlcv90d").mockResolvedValue({ candles, source: "coingecko-pro" });
  const prompt = "What is the drawdown for PUNCH?";
  const r = await runAgentGenUi({ ...request, prompt });
  expect(history.mock.calls[0][0]).toBe(punch.address);
  expect(r.reply).toMatch(/4 candles × 24h.*25\.00%/);
  history.mockResolvedValue({ candles: [candles[0], candles[2], candles[3]], source: "coingecko-pro" });
  expect((await runAgentGenUi({ ...request, prompt })).reply).toContain("Insufficient fresh candles");
  expect(r.toolTrace.map(s => s.tool)).toEqual(["analyze_ohlcv_volatility_90d"]);
  expect(market.selectedEvidence).not.toHaveBeenCalled();
  history.mockResolvedValue({ candles, source: "coingecko-pro", stale: true });
  expect((await runAgentGenUi({ ...request, prompt })).reply).toContain("Insufficient fresh candles");
});

it("uses a lowercase ticker in market questions instead of analyzing the open chart", async () => {
  vi.spyOn(cg, "fetchSolanaPools").mockResolvedValue({ pools: [punch], source: "coingecko-pro" });
  const rpc = vi.spyOn(AgentToolRunner.prototype, "inspectTokenAndOnChainRisk").mockRejectedValue(new Error("offline"));
  for (const prompt of ["Is punch a scam?", "punch có dấu hiệu lừa đảo không?"]) {
    const r = await runAgentGenUi({ ...request, activePoolAddress: SOL_POOL.address, prompt });
    expect(r.reply, prompt).toContain(punch.baseMint);
    expect(rpc).toHaveBeenLastCalledWith(expect.objectContaining({ mint: punch.baseMint }));
  }
});

it.each(["vi", "en"] as const)("keeps unknown exposure out of the priced subtotal in %s", async locale => {
  const demoPortfolio = {
    address: "DemoWallet1111111111111111111111111111111111", rpcSource: "demo-paper-wallet",
    fetchedAt: new Date(now).toISOString(), solBalance: 0, solPriceUsd: 100, totalValueUsd: 72,
    unpricedCount: 1, tokenCount: 2, token2022Count: 0, defiPositions: [],
    holdings: [
      { mint: solana.USDC_MINT, symbol: "USDC", name: "USDC", amount: 100, decimals: 6,
        priceUsd: 0.72, valueUsd: 72, tokenProgram: "spl-token" as const },
      { mint: punch.baseMint, symbol: "PUNCH", name: "PUNCH", amount: 5000, decimals: 6,
        priceUsd: 0, valueUsd: 0, tokenProgram: "spl-token" as const },
    ],
  };
  const prompt = locale === "vi" ? "Kiểm toán và tái cân bằng ví Demo" : "Audit my Demo Wallet and rebalance";
  const result = await runAgentGenUi({ ...request, locale, prompt, demoPortfolio });
  expect(result.action).toBe("reply");
  expect(result.reply).toContain("$72.00");
  expect(result.reply).toMatch(locale === "vi" ? /Số tạm tính/ : /Partial valuation/);
  expect(result.reply).not.toMatch(/\$0\.00|0%/);
  expect(result.mathAudit?.verified).toBeFalsy();
});
