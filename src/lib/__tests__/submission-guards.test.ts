import { exportOrdersCsv } from "../orders-csv";
import { fetchWithJupiterKey } from "../jupiter-gateway";
import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST as swap } from "@/app/api/jupiter-swap/route";
import { canSignMainnet, scenarioStepIds } from "../execution-policy";
import { computePipelineDemoFundingCheck, type ExecutionStepSpec } from "../execution-flow";
import { computePaperPortfolioStats, createInitialPaperWallet, depositDemoSol } from "../paper-wallet";
import { fetchJupiterDirectSwapQuote, SOL_MINT, USDC_MINT, type JupiterLiveQuote } from "../solana-onchain";
import { honorsMinimum, matchesExactIn, roundTrip } from "../swap-intent";
import { readSwapReceipt } from "../swap-receipt";
import { computeExecutionQuality } from "../quant";
import { evaluateHistoricalBacktest } from "../genui/historical-backtest";
import { computeVolatilityFromCandles } from "../genui/tools";
import { compileStrategyIR } from "../strategy-ir";
import { buildStarterFallbackIR } from "../strategy-ir/starter-fallback";
import { MissingMarketEvidence } from "../strategy-ir/formula-helpers";
import { JUP_MINT, JITOSOL_MINT, SOL_POOL, PAXG_POOL, makeEvidence } from "./helpers/pbt-strategy-ir-arbs";

const intent = { inputMint: USDC_MINT, outputMint: JUP_MINT, amountRaw: "100000000", slippageBps: 50 };
const buy = {
  ...intent, inAmount: intent.amountRaw, outAmount: "9007199254740993",
  otherAmountThreshold: "9007199254740990", routePlan: [{ dexLabel: "test" }], source: "jupiter-live",
} as unknown as JupiterLiveQuote;
const sell = { ...buy, inputMint: JUP_MINT, outputMint: USDC_MINT, inAmount: buy.outAmount,
  outAmount: "98000000", otherAmountThreshold: "97510000" };

describe("Order intent and execution gates", () => {
  it("prices the exit on the exact token quantity even beyond safe JS integers", () => {
    expect(roundTrip(buy, sell, intent)).toEqual({ returnedRaw: "98000000", deltaRaw: "-2000000", changePct: -2 });
    expect(roundTrip(buy, { ...sell, inAmount: "9007199254740992" }, intent)).toBeNull();
    expect(roundTrip(buy, { ...sell, source: "amm-fallback" }, intent)).toBeNull();
    expect(roundTrip(buy, { ...sell, outputMint: SOL_MINT }, intent)).toBeNull();
    expect(roundTrip(buy, sell, { ...intent, amountRaw: "500" })).toBeNull();
  });

  it("checks both refreshed and displayed floors, slippage, route and u64 bounds", () => {
    expect(honorsMinimum("10000", "9950", 50, "9950")).toBe(true);
    expect(honorsMinimum("10000", "9950", 50, "9951")).toBe(false);
    expect(honorsMinimum("10000", "9949", 50)).toBe(false);
    expect(honorsMinimum("18446744073709551616", "18446744073709551615", 50)).toBe(false);
    expect(matchesExactIn({ ...buy, routePlan: [] }, intent)).toBe(false);
    expect(matchesExactIn({ ...buy, swapMode: "ExactOut" }, intent)).toBe(false);
    expect(matchesExactIn({ ...buy, slippageBps: 500 }, intent)).toBe(false);
  });

  it("blocks bypasses, absent floors and a one-atom drift before the swap builder", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      Response.json({ ...buy, outAmount: "100000", otherAmountThreshold: "99499", priceImpactPct: "0.001" }));
    const call = (opts: object) => swap(new NextRequest("http://localhost/api/jupiter-swap", {
      method: "POST", body: JSON.stringify({ ...intent, userPublicKey: SOL_MINT, ...opts }),
    }));
    try {
      expect((await call({ riskOverrideConfirmed: true })).status).toBe(403);
      expect((await call({})).status).toBe(400);
      expect(spy).not.toHaveBeenCalled();
      const res = await call({ expectedOutAmountRaw: "100000", minimumOutAmountRaw: "99500" });
      expect(res.status).toBe(409);
      expect((await res.json()).code).toBe("QUOTE_INTENT_MISMATCH");
      expect(spy).toHaveBeenCalledTimes(1);
    } finally { spy.mockRestore(); }
  });

  it("does not show Clean Direct Fill on a Jupiter outage", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 503 }));
    try {
      const { quote } = await fetchJupiterDirectSwapQuote({ ...intent, inputDecimals: 6, outputDecimals: 6 });
      expect(quote.verdict).toBe("Quote unavailable");
      expect(quote.routePlan).toHaveLength(0);
      expect(quote.outAmountUi).toBeNull();
    } finally { spy.mockRestore(); }
  });

  it("prevents transitive TP/SL execution and signature requests on non-terminal surfaces", () => {
    const ids = scenarioStepIds({ steps: [
      { id: "entry" }, { id: "tp", conditionFormula: "shockPct >= trigger" },
      { id: "exit", dependsOnStepId: "tp" }, { id: "split", dependsOnStepIds: ["exit"] },
    ] as ExecutionStepSpec[] });
    expect([...ids]).toEqual(["tp", "exit", "split"]);
    expect(canSignMainnet("pipeline", "jupiter")).toBe(false);
    expect(canSignMainnet("portfolio", "jupiter")).toBe(false);
    expect(canSignMainnet("terminal", "kamino")).toBe(false);
    expect(canSignMainnet("terminal", "jupiter")).toBe(true);
  });
});

describe("Data boundaries", () => {
  it("escapes token names, CSV delimiters and spreadsheet formulas but preserves numeric PnL", () => {
    expect(exportOrdersCsv(["Symbol","Route","PnL"], [['=X("a")', "pool,1", "-2.40"]]))
      .toBe('"Symbol","Route","PnL"\n"\'=X(""a"")","pool,1","-2.40"');
  });
  it("never sends the Jupiter API key to RPC or CoinGecko", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
    vi.stubEnv("JUPITER_API_KEY", "fixture");
    try {
      await fetchWithJupiterKey("https://api.jup.ag/swap/v1/quote?amount=1", {});
      await fetchWithJupiterKey("https://api.geckoterminal.com/api/v2/", {});
      expect(new Headers(spy.mock.calls[0][1]?.headers).get("x-api-key")).toBe("fixture");
      expect(spy.mock.calls[0][1]?.redirect).toBe("error");
      expect(new Headers(spy.mock.calls[1][1]?.headers).has("x-api-key")).toBe(false);
    } finally { spy.mockRestore(); vi.unstubAllEnvs(); }
  });
});

describe("Wallet reconciliation", () => {
  const req = { signature: "sig", wallet: "payer", slot: 73, ...intent };
  const bal = (accountIndex: number, mint: string, amount: string, owner = req.wallet) =>
    ({ accountIndex, owner, mint, uiTokenAmount: { amount, decimals: 6 } });
  const tx = {
    slot: 73, transaction: { signatures: ["sig"], message: { accountKeys: [{ pubkey: "payer", signer: true },
      ...[1, 2, 3, 4].map(n => ({ pubkey: String(n), signer: false }))] } },
    meta: { err: null, fee: 5000, computeUnitsConsumed: 10250,
      preTokenBalances: [bal(1, USDC_MINT, "100000000"), bal(2, JUP_MINT, "3")],
      postTokenBalances: [bal(2, JUP_MINT, "11"), bal(3, JUP_MINT, "7"), bal(4, JUP_MINT, "2000", "elsewhere")] },
  };
  it("sums wallet deltas across token accounts and includes created and closed accounts", () => {
    expect(readSwapReceipt(tx, req)).toMatchObject({ spentRaw: "100000000", receivedRaw: "15", feeLamports: 5000 });
  });
  it("does not infer a fill from failed, ambiguous, lagging or unrelated receipts", () => {
    expect(readSwapReceipt(null, req)).toBeNull();
    const rows = tx.meta.postTokenBalances;
    for (const invalid of [
      { fee: -1 }, { postTokenBalances: [...rows, rows[0]] },
      { postTokenBalances: [bal(2, JUP_MINT, "11", "other-owner"), rows[1]] },
      { postTokenBalances: [bal(2, JUP_MINT, "1.5")] },
      { postTokenBalances: [{ ...rows[0], uiTokenAmount: { decimals: 7, amount: "50" } }] },
    ]) expect(readSwapReceipt({ ...tx, meta: { ...tx.meta, ...invalid } }, req)).toBeNull();
    expect(readSwapReceipt({ ...tx, meta: { ...tx.meta, err: "failed" } }, req)).toBeNull();
    for (const change of [{ wallet: "other" }, { slot: 74 }, { signature: "other" }, { outputMint: SOL_MINT }]) {
      expect(readSwapReceipt(tx, { ...req, ...change })).toBeNull();
    }
  });
  it("requires the actual mint to stake even with spare cash, with no PnL from a Demo deposit", () => {
    const paper = createInitialPaperWallet();
    const stake = { step: { id: "stake", protocol: "jito", actionKind: "stake", inputMint: SOL_MINT,
      inputSymbol: "SOL", outputMint: JITOSOL_MINT, outputSymbol: "jitoSOL", fundingSource: "wallet" } as ExecutionStepSpec,
      live: { amountUsd: SOL_POOL.priceUsd, tokenAmountUi: 1, active: true } };
    const funded = depositDemoSol(paper, 1, SOL_POOL);
    expect(computePipelineDemoFundingCheck([stake], paper).hasShortfall).toBe(true);
    expect(computePipelineDemoFundingCheck([stake], funded).hasShortfall).toBe(false);
    const fake = { ...funded, positions: { [JUP_MINT]: { ...funded.positions[SOL_MINT], mint: JUP_MINT } } };
    expect(computePipelineDemoFundingCheck([stake], fake).hasShortfall).toBe(true);
    expect(funded.usdcBalance).toBe(paper.usdcBalance);
    expect(funded.trades).toHaveLength(0);
    expect(computePaperPortfolioStats(funded).totalPnlUsd).toBe(0);
    const tick = { priceUsd: SOL_POOL.priceUsd + 2, updatedAt: Date.now(), error: null };
    const marked = depositDemoSol(paper, 1, SOL_POOL, tick);
    expect(computePaperPortfolioStats(marked, { [SOL_MINT]: tick.priceUsd }).totalPnlUsd).toBe(0);
    expect(depositDemoSol(paper, 1, SOL_POOL, { ...tick, updatedAt: tick.updatedAt - 60_000 })
      .positions[SOL_MINT].costBasisUsd).toBe(SOL_POOL.priceUsd);
    expect(depositDemoSol(paper, 1, { ...SOL_POOL, baseMint: JUP_MINT })).toBe(paper);
  });
});

describe("Economic evidence", () => {
  it("summarizes only observed LP replay data and distinguishes throttling from a flat return", () => {
    const ir = buildStarterFallbackIR("Run a 90 day backtest $5000 SOL/USDC LP vs holding");
    const unavailable = { ...makeEvidence(), ohlcvCandles: [], ohlcvSource: "rate-limited" };
    const empty = compileStrategyIR(ir, unavailable).replySummary;
    expect(empty).toContain("429");
    expect(empty).not.toMatch(/\$0|Flat market/);
    const ohlcvCandles = Array.from({ length: 20 }, (_, i) => ({
      t: 1_700_000_000 + i * 86400, d: String(i), c: 100, l: 100, h: 100,
    }));
    const history = { ...unavailable, ohlcvSource: "geckoterminal-public", ohlcvCandles };
    expect(compileStrategyIR(ir, history).replySummary).toContain("20 bars from geckoterminal-public");
    expect(compileStrategyIR({ ...ir, locale: "vi" }, history).replySummary).toContain("20 nến");
  });

  it("does not synthesize a pool for an empty result, fake SOL or missing hedge", () => {
    const sol = buildStarterFallbackIR("backtest $10 SOL/USDC");
    const empty = { ...makeEvidence(), primaryPool: null, pools: [], poolsByMint: {} };
    expect(() => compileStrategyIR(sol, empty)).toThrow(/SOL/);
    expect(() => compileStrategyIR(sol, { ...empty, primaryPool: { ...SOL_POOL, baseMint: JUP_MINT } })).toThrow(/SOL/);
    expect(() => compileStrategyIR(buildStarterFallbackIR("$3,000 max loss $300"), { ...empty, primaryPool: SOL_POOL })).toThrow(/PAXG/);
  });
  it("enforces the same PAXG liquidity floor with a preloaded pool or live scan", () => {
    const ir = buildStarterFallbackIR("$3,000 max loss $300");
    const gold = { ...PAXG_POOL, reserveUsd: 101912.44 };
    const evidence = { ...makeEvidence(), pools: [SOL_POOL, gold], poolsByMint: {} };
    expect(() => compileStrategyIR(ir, evidence)).toThrow(/PAXG/);
    const error = new MissingMarketEvidence("PAXG", gold.reserveUsd);
    expect(error.describe(false)).toMatch(/101,912.*150,000.*No orders/);
    expect(error.describe(true)).toMatch(/101,912.*150,000.*Chưa tạo lệnh/);
    expect(new MissingMarketEvidence("PAXG").describe(false)).toContain("No reliable price");
    const eligible = { ...gold, reserveUsd: 150000 };
    expect(() => compileStrategyIR(ir, { ...evidence, pools: [SOL_POOL, eligible] })).not.toThrow();
  });

  it("uses explicit amounts and never adds a silent 50% swap to an unspecified allocation", () => {
    const ir = buildStarterFallbackIR("0,05 SOL Jito Kamino Orca LP", "vi");
    expect(ir.capital.amount).toBe(0.05);
    expect(ir.legs[2]).not.toHaveProperty("swapRatioToBasePct");
    for (const split of ["swap 50% of borrowed USDC", "dùng 50% số USDC vay được"]) {
      expect(buildStarterFallbackIR("100 SOL Jito Kamino Orca LP " + split).legs[2]).toMatchObject({ swapRatioToBasePct: 50 });
    }
    expect(buildStarterFallbackIR("backtest $10 SOL").capital.amount).toBe(10);
    expect(buildStarterFallbackIR("$10,000 max loss $300").capital.amount).toBe(10000);
  });
  it("refuses to present saved illustrative candles as historical PnL", () => {
    const candles = Array.from({ length: 12 }, (_, i) => ({ t: 86400 * i, d: String(i), c: 100 + i }));
    for (const flag of [{ source: "synthetic" }, { source: "fallback" }, { isSyntheticFallback: true }]) {
      const replay = evaluateHistoricalBacktest({
        type: "historical-backtest", title: "legacy", symbol: "SOL", strategy: "clmm-lp", candles, ...flag,
      }, { capitalUsd: 1000 });
      expect(replay.points).toEqual([]);
      expect(replay.daysCount).toBe(0);
    }
  });

  it("leaves APR zero and a 2% band intact on flat prices", () => {
    const candles = Array.from({ length: 90 }, (_, i) => ({ t: 86400 * i, d: String(i), c: 100 }));
    const replay = evaluateHistoricalBacktest({
      type: "historical-backtest", title: "lp", symbol: "SOL", strategy: "clmm-lp", candles,
    }, { capitalUsd: 1000, rangePct: 2, baseAprPct: 0 });
    expect(replay.totalFeesUsd).toBe(0);
    expect(replay.finalStrategyUsd).toBe(1000);
    expect(replay.lowerBoundPrice).toBe(98);
    expect(replay.upperBoundPrice).toBe(102);
    expect(computeVolatilityFromCandles("pool", 100, candles.map(c => ({ close: c.c })), "coingecko").sigmaDailyPct).toBe(0);
    expect(() => computeVolatilityFromCandles("pool", 100, [], "fallback")).toThrow(/observed/);
  });
  it("does not assume a minimum $2,500 depth for a dead pool", () => {
    const result = computeExecutionQuality({ ...SOL_POOL, reserveUsd: 0 }, 5);
    expect(result.maxSafeOrder1PctUsd).toBe(0);
    expect(result.estimatedSlippagePct).toBeNull();
    expect(result.recommendedSplits).toBeNull();
    expect(result.verdict).toBe("High Slippage Risk");
  });
});
