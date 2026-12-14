import { afterEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { NextRequest } from "next/server";
import { POST } from "@/app/api/whiteboard-plan/route";
import { DEFAULT_NODE_PARAMS } from "@/whiteboard/layout";
import type { AgentToolStep } from "@/whiteboard/types";
import type { AgentGenUiResponse } from "../genui/types";
import { runAgentGenUi } from "../agent-genui";
import { clearCoinGeckoCachesForTest } from "../coingecko";
import { buildExecutionFlowFromGenUi } from "../execution-flow";
import { buildGenUiMarketContext, evaluateGenUiApp, parseAndNormalizeGenUiAppSpec, resolveSpecCoupledPool } from "../genui-engine";
import { AgentToolRunner, cachePools } from "../genui/tools";
import { fetchLpReplay } from "../genui/pool-replay";
import { replayMarket } from "../genui/replay-series";
import { lpReplayPrompt } from "../genui/replay-starter";
import { describeLpReplay, unavailableReplay } from "../genui/replay-summary";
import { rehydratePatchedSpec, stripSpecForLlmPatch } from "../strategy-ir/computed-compactor";
import { fetchEvidenceForStrategyIR } from "../strategy-ir/evidence-fetcher";
import { bindReplayVenue } from "../strategy-ir/lp-replay";
import { recompileGenUiSpecForLocale, reconstructEvidenceFromSpec } from "../strategy-ir/recompile";
import { evaluateHistoricalBacktest, type HistoricalCandlePoint } from "../genui/historical-backtest";
import { buildStarterFallbackIR } from "../strategy-ir/starter-fallback";
import { compileStrategyIR } from "../strategy-ir/compiler";
import { SOL_POOL, JUP_POOL, makeEvidence } from "./helpers/pbt-strategy-ir-arbs";

const day = 86400;
const bar = (i: number, c = 100): HistoricalCandlePoint => ({
  t: i * day, d: String(i), c, l: c, h: c,
});
const replay = (candles: HistoricalCandlePoint[]) => evaluateHistoricalBacktest({
  type: "historical-backtest", title: "LP", symbol: "SOL", strategy: "clmm-lp", candles,
}, { capitalUsd: 10_000, rangePct: 15, baseAprPct: 10 });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  clearCoinGeckoCachesForTest();
});

describe("LP replay evidence", () => {
  it.each(["Punch/SOL", "JUP/SOL", "SOL/USDT", "SOL/USDC"])("retains both legs of %s without an LLM", pair => {
    const [base, quoteAsset] = pair.split("/");
    const ir = buildStarterFallbackIR("Run a real 90-day CoinGecko historical backtest comparing $5,000 " +
      pair + " ±15% CLMM LP vs holding the initial token mix (HODL)", "en", base);
    expect(ir.legs[0]).toMatchObject({ baseAsset: base.toUpperCase(), quoteAsset });
  });

  it.each([
    ["orca_whirlpool", "orca"],
    ["raydium-clmm", "raydium"],
    ["meteora_dlmm", "meteora"],
    ["meteora-damm-v2", "model"],
  ] as const)("binds the replay to the supported CLMM venue for %s", (dexId, dex) => {
    const ir = buildStarterFallbackIR("backtest $500 SOL/USDC ±15%", "en");
    const primaryPool = { ...SOL_POOL, dexId };
    const bound = bindReplayVenue(ir, {
      ...makeEvidence(), primaryPool, ohlcvSource: "coingecko-pro", ohlcvCandles: [bar(0), bar(1), bar(2)],
    }, primaryPool);
    expect(bound.legs[0]).toMatchObject({ kind: "clmm-lp", dex });
  });

  it("never prices JUP/SOL using JUP/USDC candles", () => {
    const ir = buildStarterFallbackIR("backtest $500 JUP/SOL ±15%", "en");
    const result = compileStrategyIR(ir, {
      ...makeEvidence(), primaryPool: JUP_POOL, pools: [JUP_POOL, SOL_POOL],
      ohlcvSource: "coingecko-pro", ohlcvCandles: [bar(0), bar(1), bar(2)],
    });
    const widget = result.spec.widgets.find(w => w.type === "historical-backtest");
    expect(widget?.candles).toEqual([]);
    expect(result.spec.executionSteps).toEqual([]);
    expect(result.replySummary).not.toMatch(/PnL|\$0/);
  });

  it("deduplicates identical bars without earning another period of fees", () => {
    const bars = [bar(0), bar(1), bar(2), bar(3)];
    const result = replay(bars);
    expect(result.totalFeesUsd).toBe(10.75);
    expect(replay([...bars, bar(1)])).toEqual(result);
    expect(result.elapsedSeconds).toBe(3 * day);
    expect(result.inRangeBars).toBe(4);
  });

  it("does not manufacture data for gaps, corrupt closes or conflicting duplicates", () => {
    for (const candles of [
      [bar(0), bar(1), bar(2), bar(5)],
      [bar(0), bar(1), bar(1, 101), bar(2)],
      [bar(0), bar(1, NaN), bar(2)],
      [bar(0), { ...bar(1), l: 101 }, bar(2)],
    ]) {
      expect(replay(candles).points).toEqual([]);
    }
  });

  it("is invariant to ordering and retransmission across price paths", () => {
    fc.assert(fc.property(fc.array(fc.integer({ min: 1, max: 500 }), { minLength: 3, maxLength: 80 }), prices => {
      const bars = prices.map((c, i) => bar(i, c));
      expect(replay([...bars, ...bars].reverse())).toEqual(replay(bars));
    }), { seed: 1212, numRuns: 80 });
  });
});

const marketPool = {
  ...JUP_POOL, address: "HJPjoWUrhoZzkNfRpHuieeFk9WcZWjwy6PBjZ81ngndJ",
  name: "JUP / SOL", quoteMint: SOL_POOL.baseMint, quoteSymbol: "SOL",
  dexId: "pumpswap", dexName: "PumpSwap", isSolPaired: true,
};

function mockBars(options: {
  pool?: typeof marketPool;
  metaQuote?: string;
  missingUsd?: boolean;
  dailyCount?: number;
  fourHourCount?: number;
  translatedDays?: number;
  priceFault?: "pair-twice" | "usd-twice" | "swapped" | "last-usd" | "both-usd" | "wrong-quote-mints";
  quoteError?: number;
  quoteScale?: number;
  missingDirect?: boolean;
  stale?: boolean;
  gap?: boolean;
  conflict?: boolean;
  status?: number;
} = {}) {
  const pool = options.pool ?? marketPool;
  const fetcher = vi.fn(async (input: string) => {
    const url = new URL(input);
    if (url.origin === "https://translator.invalid" && options.translatedDays !== undefined) {
      const ir = buildStarterFallbackIR(lpReplayPrompt("JUP/SOL", "en"), "en");
      ir.horizonDays = options.translatedDays;
      return Response.json({ choices: [{ message: { content: JSON.stringify(ir) } }] });
    }
    if (!url.pathname.endsWith("/ohlcv/day") && !url.pathname.endsWith("/ohlcv/hour")) {
      throw new Error("Unexpected external API call");
    }
    if (options.status) return new Response("", { status: options.status });
    const daily = url.pathname.endsWith("day");
    const interval = daily ? day : day / 6;
    const cutoff = Number(url.searchParams.get("before_timestamp")) + 1;
    const usd = url.searchParams.get("currency") === "usd";
    const quote = url.searchParams.get("token") === "quote";
    if (quote && options.quoteError) return new Response("", { status: options.quoteError });
    const rows = Array.from({ length: daily ? options.dailyCount ?? 3 : options.fourHourCount ?? 4 }, (_, i) => {
      const tokenPrice = 0.01;
      const baseUsd = 1 + i;
      const scaled = !i && options.priceFault === "both-usd";
      let close = usd ? baseUsd : tokenPrice;
      if (quote) close = baseUsd / tokenPrice * (options.quoteScale ?? 1) * (scaled ? 2 : 1);
      else if (options.priceFault === "pair-twice") close = tokenPrice;
      else if (options.priceFault === "usd-twice") close = baseUsd;
      else if (options.priceFault === "swapped") close = usd ? tokenPrice : baseUsd;
      else if (usd && !i && (scaled || options.priceFault === "last-usd")) close *= 2;
      // The injected last close is inside the original USD high/low.
      const high = usd && !quote && !i ? Math.max(3, close) : close;
      return [cutoff - (i + (options.stale ? 2 : 1)) * interval, close, high, close, close, 500];
    });
    if (options.gap || (usd && options.missingUsd) || (quote && options.missingDirect)) rows.splice(1, 1);
    if (options.conflict) rows.push([rows[0][0], 2, 2, 2, 2, 100]);
    return Response.json({
      data: { attributes: { ohlcv_list: rows } },
      meta: quote && options.priceFault !== "wrong-quote-mints"
        ? { base: { address: pool.quoteMint }, quote: { address: pool.baseMint } }
        : { base: { address: pool.baseMint }, quote: { address: options.metaQuote ?? pool.quoteMint } },
    });
  });
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}

describe("selected pool → CoinGecko → compiler → replay → execution", () => {
  it.each(["vi", "en"] as const)("retains the exact spot pool and FX with a configured LLM (%s)", async locale => {
    const fetcher = mockBars();
    vi.stubEnv("LLM_API_KEY", "fixture");
    cachePools([marketPool]);
    const response = await runAgentGenUi({
      prompt: lpReplayPrompt("JUP/SOL", locale).replace("90", "2"), locale,
      currentGraph: { nodes: [], edges: [] }, activePoolAddress: marketPool.address,
    });
    expect(response.llmCallsUsed).toBe(0);
    expect(fetcher).toHaveBeenCalledTimes(3);
    const node = response.nextGraph.nodes.find(n => n.kind === "genui-app")!;
    expect(node.poolAddress).toBe(marketPool.address);
    const spec = parseAndNormalizeGenUiAppSpec(JSON.parse(JSON.stringify(node.genUiApp)))!;
    expect(spec).toBeTruthy();
    const other = recompileGenUiSpecForLocale(spec, locale === "vi" ? "en" : "vi");
    expect(other.recompiled).toBe(true);
    for (const app of [spec, other.spec]) {
      const lp = app.widgets.find(w => w.type === "historical-backtest")!;
      expect(lp.market).toMatchObject({ ...replayMarket(marketPool, day), requestedDays: 2 });
      expect(lp.title).toContain("JUP/SOL");
      expect(app.inputs.find(i => i.key === "baseAprPct")?.defaultValue).toBe(0);
      const result = evaluateGenUiApp(app, {}, buildGenUiMarketContext(marketPool))
        .widgets.find(w => w.type === "historical-backtest")!;
      // Flat JUP/SOL, both prices drop by 2/3 in USD. A USD-cash benchmark would be wrong.
      expect(result.points.map(p => p.strategyUsd)).toEqual([5000, 3333.33, 1666.67]);
      expect(result.alphaVsHodlUsd).toBe(0);
      expect(result.maxDrawdownPct).toBe(-66.67);
      expect(result.elapsedSeconds).toBe(2 * day);
      expect(app.executionSteps ?? []).toHaveLength(0);
      const flow = buildExecutionFlowFromGenUi({
        genUiNode: { ...node, genUiApp: app }, pool: SOL_POOL, prompt: "Orca LP",
      });
      expect(flow.steps).toHaveLength(0);
    }
  });

  it.each([
    ["Backtest JUP/SOL với 2 SOL", "SOL", 2, 600],
    ["Backtest JUP/SOL with 50 JUP", "JUP", 50, 150],
    ["Backtest JUP/SOL với 0,05 SOL", "SOL", 0.05, 15],
  ] as const)("values token principal at entry independently of today's prices (%s)", async (prompt, symbol, qty, entryUsd) => {
    const pool = { ...marketPool, quotePriceUsd: 60, priceUsd: 0.25 };
    mockBars({ pool });
    const data = await fetchLpReplay(pool);
    const ir = buildStarterFallbackIR(prompt, "en");
    expect(ir.capital).toEqual({ denomination: "token", amount: qty, symbol });
    const { spec } = compileStrategyIR(ir, {
      ...makeEvidence(), primaryPool: pool, pools: [pool], poolsByMint: {},
      ohlcvMarket: data.market, ohlcvCandles: data.candles, ohlcvSource: data.source,
    });
    const saved = parseAndNormalizeGenUiAppSpec(JSON.parse(JSON.stringify(spec)))!;
    const translated = recompileGenUiSpecForLocale(saved, "vi");
    expect(translated.recompiled).toBe(true);
    for (const app of [spec, saved, translated.spec]) {
      const ctx = buildGenUiMarketContext({ ...pool, priceUsd: 5 });
      const result = evaluateGenUiApp(app, {}, ctx);
      const history = result.widgets.find(w => w.type === "historical-backtest")!;
      // First JUP/SOL close = 0.01, JUP = $3 and SOL = $300. Current prices belong to the stress model.
      expect(history.points.map(p => p.strategyUsd)).toEqual([entryUsd, entryUsd * 2 / 3, entryUsd / 3]);
      expect(history.finalBenchmarkUsd).toBe(entryUsd / 3);
      expect(result.scope.capitalUsd).toBeCloseTo(qty * (symbol === "SOL" ? 60 : 5));
      const doubled = evaluateGenUiApp(app, { capitalQty: qty * 2 }, ctx);
      expect(doubled.widgets.find(w => w.type === "historical-backtest")!.points[0].strategyUsd).toBe(entryUsd * 2);
    }
  });

  it("never substitutes the live base price for a missing quote mark or a different funding token", async () => {
    const pool = { ...marketPool, quotePriceUsd: 60 };
    mockBars({ pool });
    const data = await fetchLpReplay(pool);
    const ir = buildStarterFallbackIR("backtest JUP/SOL with 2 SOL", "en");
    const evidence = {
      ...makeEvidence(), primaryPool: pool, pools: [pool], poolsByMint: {},
      ohlcvMarket: data.market, ohlcvCandles: data.candles, ohlcvSource: data.source,
    };
    expect(() => compileStrategyIR(ir, { ...evidence, primaryPool: marketPool })).toThrow(/SOL/);
    const { spec } = compileStrategyIR(ir, evidence);
    const app = structuredClone(spec);
    app.inputs.find(i => i.key === "capitalQty")!.unit = "JUP";
    const result = evaluateGenUiApp(app, {}, buildGenUiMarketContext(pool));
    expect(result.widgets.find(w => w.type === "historical-backtest")).toMatchObject({
      points: [], source: "invalid-capital",
    });
  });

  it("opens a chat tab with quote-token principal even when the board has no separate SOL pool", async () => {
    vi.stubEnv("LLM_API_KEY", "");
    vi.stubEnv("DEEPSEEK_API_KEY", "");
    const pool = { ...marketPool, quotePriceUsd: 60, priceUsd: 0.25 };
    const fetcher = mockBars({ pool });
    cachePools([pool]);
    const response = await runAgentGenUi({
      prompt: "Backtest JUP/SOL with 2 SOL ±15%", locale: "en",
      currentGraph: { nodes: [], edges: [] }, activePoolAddress: pool.address,
    });
    const node = response.nextGraph.nodes.find(n => n.kind === "genui-app")!;
    expect(node.params.capitalUsd).toBe(120);
    const result = evaluateGenUiApp(node.genUiApp!, {}, buildGenUiMarketContext(pool));
    const replay = result.widgets.find(w => w.type === "historical-backtest")!;
    expect(replay.points[0].strategyUsd).toBe(600);
    expect(replay.finalStrategyUsd).toBe(200);
    expect(response.reply).toContain("-$400");
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("preserves HTTP 429 through the assistant, JSON and locale switch without reporting any returns", async () => {
    const fetcher = mockBars({ status: 429 });
    cachePools([marketPool]);
    const response = await runAgentGenUi({
      prompt: lpReplayPrompt("JUP/SOL", "en"), locale: "en",
      currentGraph: { nodes: [], edges: [] }, activePoolAddress: marketPool.address,
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(response.reply).toContain("429");
    expect(response.reply).not.toMatch(/PnL|\$0/);
    const node = response.nextGraph.nodes.find(n => n.kind === "genui-app")!;
    const spec = parseAndNormalizeGenUiAppSpec(JSON.parse(JSON.stringify(node.genUiApp)))!;
    const translated = recompileGenUiSpecForLocale(spec, "vi");
    expect(translated.recompiled).toBe(true);
    const result = evaluateGenUiApp(translated.spec, {}, buildGenUiMarketContext(marketPool));
    const history = result.widgets.find(w => w.type === "historical-backtest")!;
    expect(history.points).toEqual([]);
    expect(describeLpReplay(history, true)).toContain("429");
    expect(translated.spec.executionSteps ?? []).toHaveLength(0);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("keeps the pool direction on a locale switch even when the base is a stablecoin", async () => {
    const pool = { ...marketPool, name: "USDC / SOL", baseSymbol: "USDC", baseMint: SOL_POOL.quoteMint, priceUsd: 1 };
    mockBars({ pool });
    const data = await fetchLpReplay(pool);
    const { spec } = compileStrategyIR(buildStarterFallbackIR("backtest $400 USDC/SOL", "en"), {
      ...makeEvidence(), primaryPool: pool, pools: [pool], poolsByMint: {},
      ohlcvMarket: data.market, ohlcvCandles: data.candles, ohlcvSource: data.source,
    });
    const translated = recompileGenUiSpecForLocale(spec, "vi");
    expect(translated.recompiled).toBe(true);
    const lp = translated.spec.widgets.find(w => w.type === "historical-backtest")!;
    expect(lp.title).toContain("USDC/SOL");
    expect(lp.candles).toEqual(data.candles);
    expect(translated.spec.executionSteps).toHaveLength(0);
  });

  it("uses four-hour closed intervals for young pools, with an explicit window under a day", async () => {
    const fetcher = mockBars({ dailyCount: 2 });
    const data = await fetchLpReplay(marketPool, day * 1_000_000 + 12345);
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(data.market.intervalSeconds).toBe(14400);
    expect(data.candles.map(c => c.quoteUsd)).toEqual([400, 300, 200, 100]);
    const result = evaluateHistoricalBacktest({
      type: "historical-backtest", strategy: "clmm-lp", title: "Test", symbol: "JUP", ...data,
    }, { capitalUsd: 1000 });
    expect(result.elapsedSeconds).toBe(43200);
    expect(describeLpReplay(result, false)).toContain("12h");
    expect(result.netReturnPct).toBe(-75);
  });

  it.each([
    [{ metaQuote: SOL_POOL.quoteMint }, "pool-mismatch"],
    [{ missingUsd: true }, "missing-quote"],
    [{ stale: true }, "stale-history"],
    [{ dailyCount: 5, gap: true }, "missing-intervals"],
    [{ conflict: true }, "conflicting-candles"],
    [{ status: 429 }, "rate-limited"],
    [{ status: 500 }, "provider-error"],
  ] as const)("withholds unavailable prices for %j", async (config, expected) => {
    mockBars(config);
    const data = await fetchLpReplay(marketPool);
    expect(data.source).toBe(expected);
    expect(data.candles).toEqual([]);
  });

  it("does not silently switch to a second pool after a selected address fails to resolve", async () => {
    const runner = new AgentToolRunner();
    const fetcher = mockBars();
    await expect(fetchEvidenceForStrategyIR({
      ir: buildStarterFallbackIR("backtest JUP/SOL"), runner,
      activePoolAddress: "missing", activePoolMeta: null, resolvedBoardPools: [marketPool],
    })).rejects.toThrow(/JUP\/SOL/);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("rejects impersonated quote mints and mismatched provenance", async () => {
    const ir = buildStarterFallbackIR("backtest JUP/SOL");
    const fake = { ...marketPool, quoteMint: SOL_POOL.quoteMint };
    const runner = new AgentToolRunner();
    await expect(fetchEvidenceForStrategyIR({
      ir, runner, activePoolMeta: fake, resolvedBoardPools: [marketPool],
    })).rejects.toThrow(/JUP\/SOL/);
    for (const bad of [{ address: "other" }, { dexId: "orca" }, { baseMint: "other" }, { quoteMint: "other" }]) {
      const app = compileStrategyIR(ir, {
        ...makeEvidence(), primaryPool: marketPool,
        ohlcvMarket: { ...replayMarket(marketPool, day), ...bad },
        ohlcvSource: "coingecko-pro", ohlcvCandles: [bar(0), bar(1), bar(2)],
      });
      expect(app.spec.widgets.find(w => w.type === "historical-backtest")?.candles).toEqual([]);
      expect(app.spec.executionSteps).toHaveLength(0);
    }
  });

  it("anchors the deposit to the selected address and ignores AI-provided candles and pool labels", async () => {
    const selected = { ...SOL_POOL, address: marketPool.address };
    mockBars({ pool: selected });
    const data = await fetchLpReplay(selected);
    const spec = compileStrategyIR(buildStarterFallbackIR("backtest SOL/USDC"), {
      ...makeEvidence(), primaryPool: selected, ohlcvMarket: data.market,
      ohlcvCandles: data.candles, ohlcvSource: data.source,
    }).spec;
    expect(spec.executionSteps?.find(s => s.action === "lp")?.poolAddress).toBe(selected.address);
    const patch = stripSpecForLlmPatch(spec);
    const lp = patch.widgets.find(w => w.type === "historical-backtest")!;
    lp.candles = [bar(0, 1), bar(1, 9999)];
    lp.title = "Wrong pair";
    lp.market = replayMarket(marketPool, day);
    const restored = rehydratePatchedSpec(patch, spec);
    expect(restored.widgets.find(w => w.type === "historical-backtest")).toEqual(
      spec.widgets.find(w => w.type === "historical-backtest"),
    );
  });
});


describe("close-to-close inventory accounting", () => {
  const market = replayMarket(marketPool, day);
  const sample = (prices: number[], marks: number[], capitalUsd = 5_000) => evaluateHistoricalBacktest({
    type: "historical-backtest", title: "CLMM", symbol: "JUP", strategy: "clmm-lp", market,
    candles: prices.map((p, i) => ({ ...bar(i, p), quoteUsd: marks[i] })),
  }, { capitalUsd, rangePct: 15, baseAprPct: 0 });

  it("marks both sides of asymmetric price moves using actual token inventory", () => {
    // Independent unit oracle. Below the band LP owns only base. Above it LP owns only quote.
    const prices = [4, 3, 4.25, 5, 4];
    const usd = [80, 90, 70, 60, 100];
    const result = sample(prices, usd);
    const lower = Math.sqrt(3.4);
    const upper = Math.sqrt(4.6);
    const quantities = (p: number) => {
      const root = Math.max(lower, Math.min(upper, Math.sqrt(p)));
      return [1 / root - 1 / upper, root - lower];
    };
    const [base, quote] = quantities(4);
    const liquidity = 5000 / (4 * base + quote) / 80;
    expect(result.points).toHaveLength(prices.length);
    result.points.forEach((point, i) => {
      const p = prices[i];
      const [x, y] = quantities(p);
      expect(point.price).toBeCloseTo(p * usd[i], 7);
      expect(point.strategyUsd).toBeCloseTo((x * p + y) * liquidity * usd[i], 2);
      expect(point.benchmarkUsd).toBeCloseTo((base * p + quote) * liquidity * usd[i], 2);
      expect(point.strategyUsd).toBeLessThanOrEqual(point.benchmarkUsd);
    });
    expect(result.netReturnPct).toBe(25);
    expect(result.inventory?.final).toEqual(result.inventory?.initial);
    const above = sample([4, 5, 6], [80, 70, 60]);
    expect(above.inventory).toMatchObject({ atClose: "above", final: { base: 0 } });
    expect(above.inventory!.final.quote * 60).toBeCloseTo(above.finalStrategyUsd, 2);
    const below = sample([4, 3, 2], [80, 70, 60]);
    expect(below.inventory).toMatchObject({ atClose: "below", final: { quote: 0 } });
    expect(below.inventory!.final.base * 2 * 60).toBeCloseTo(below.finalStrategyUsd, 2);
    expect(result.inRangeBars).toBe(3);
    expect(result.totalFeesUsd).toBe(0);
  });

  it("never beats the same starting inventory before fees and scales with the USD price of the quote", () => {
    fc.assert(fc.property(
      fc.array(fc.tuple(fc.integer({ min: 1, max: 1_000 }), fc.integer({ min: 1, max: 400 })),
        { minLength: 3, maxLength: 20 }),
      pairs => {
        const prices = pairs.map(([p]) => p / 1e8);
        const usd = pairs.map(([, q]) => q);
        const result = sample(prices, usd);
        const scaled = sample(prices, usd.map(q => q * 2));
        expect(result.points).toHaveLength(pairs.length);
        expect(result.points[0].strategyUsd).toBe(5000);
        for (const point of result.points) expect(point.strategyUsd).toBeLessThanOrEqual(point.benchmarkUsd);
        // Doubling every USD mark halves initial token quantities with unchanged capital.
        expect(scaled.points.map(p => p.strategyUsd)).toEqual(result.points.map(p => p.strategyUsd));
        expect(scaled.inventory!.initial.base).toBe(result.inventory!.initial.base / 2);
        expect(scaled.inventory!.initial.quote).toBe(result.inventory!.initial.quote / 2);
      },
    ), { seed: 912, numRuns: 100 });
  });

  it("preserves sub-cent returns through final percentage calculation", () => {
    const result = sample([1, 1, 1], [100, 100, 101], 0.10);
    expect(result.netReturnPct).toBe(1);
    expect(result.benchmarkReturnPct).toBe(1);
    expect(sample([1, 1, 1], [100, 100, 101], 0).points).toEqual([]);
  });

  it("refuses partial FX, unexpected cadence and non-finite valuations", () => {
    expect(sample([1, 1, 1], [1, 1]).points).toEqual([]);
    expect(sample([1, 1, 1], [1, 0, 1]).points).toEqual([]);
    expect(sample([1, 1, 1], [1, 1, Number.MAX_VALUE]).points).toEqual([]);
    const candles = [0, 1, 2].map(i => ({ ...bar(i * 2, 1), quoteUsd: 100 }));
    const gap = evaluateHistoricalBacktest({
      type: "historical-backtest", title: "CLMM", symbol: "JUP", strategy: "clmm-lp", market, candles,
    }, { capitalUsd: 1000, baseAprPct: 100 });
    expect(gap.source).toBe("missing-intervals");
    expect(gap.points).toEqual([]);
  });

  it("withholds results if a saved capital or observed bar is corrupt", async () => {
    const candles = [0, 1, 2].map(i => ({ ...bar(i), quoteUsd: 100 }));
    const result = evaluateHistoricalBacktest({
      type: "historical-backtest", title: "LP", symbol: "JUP", strategy: "clmm-lp", market, candles,
    }, {});
    expect(result.source).toBe("invalid-capital");
    expect(result.points).toEqual([]);
    const { spec } = await savedReplay();
    expect(calculatedHistory(spec).points).toHaveLength(3);
    for (const patch of [{ h: 0 }, { l: -1 }, { h: null }, { l: "oops" }]) {
      const edited = structuredClone(spec);
      const replay = edited.widgets.find(w => w.type === "historical-backtest")!;
      Object.assign(replay.candles[1], patch);
      const restored = parseAndNormalizeGenUiAppSpec(edited)!;
      expect(restored.widgets.find(w => w.type === "historical-backtest")).toMatchObject({
        candles: [], source: "invalid-candle",
      });
    }
  });

  it("preserves the selected pool when the board opens a different pair or same-ticker mint", async () => {
    const { spec } = await savedReplay();
    expect(calculatedHistory(spec).points).toHaveLength(3);
    const wrongMint = { ...marketPool, baseMint: SOL_POOL.quoteMint };
    expect(resolveSpecCoupledPool(spec, wrongMint, [JUP_POOL, marketPool]).pool).toEqual(marketPool);
    expect(resolveSpecCoupledPool(spec, JUP_POOL, [wrongMint]).pool).toBeNull();
    for (const legacy of [true, false]) {
      const edited = structuredClone(spec);
      const widget = edited.widgets.find(w => w.type === "historical-backtest")!;
      if (legacy) {
        delete widget.market;
        widget.candles = [bar(0), bar(1), bar(2)];
      } else {
        edited.swapTargetPoolAddress = JUP_POOL.address;
      }
      const patch = rehydratePatchedSpec(stripSpecForLlmPatch(edited), edited);
      const translated = recompileGenUiSpecForLocale(edited, "vi").spec;
      for (const app of [edited, patch, translated]) {
        const result = evaluateGenUiApp(app, {}, buildGenUiMarketContext(marketPool))
          .widgets.find(w => w.type === "historical-backtest")!;
        expect(result.points).toEqual([]);
        expect(describeLpReplay(result, false)).not.toContain("PnL");
      }
    }
  });
});


describe("LP request → measured close-to-close window", () => {
  function request(days: string, locale: "vi" | "en", forceLlmRetry = false) {
    return requestPeriod(locale === "vi" ? days + " ngày" : days + "-day", locale, forceLlmRetry);
  }

  async function requestPeriod(period: string, locale: "vi" | "en", forceLlmRetry = false) {
    cachePools([marketPool]);
    vi.stubEnv("LLM_BASE_URL", "https://translator.invalid/v1");
    vi.stubEnv("LLM_API_KEY", forceLlmRetry ? "fixture" : "");
    return runAgentGenUi({
      prompt: lpReplayPrompt("JUP/SOL", locale).replace(/90-day|90 ngày/, period), locale, forceLlmRetry,
      currentGraph: { nodes: [], edges: [] }, activePoolAddress: marketPool.address,
    });
  }

  it.each([
    [1, "en", false], [7, "vi", false], [7, "en", true], [30, "vi", true], [30, "en", false], [90, "en", false],
  ] as const)("sizes the position at the first of N+1 closes for %i days (%s, LLM %s)", async (days, locale, llm) => {
    mockBars({ dailyCount: 91, translatedDays: days });
    const response = await request(String(days), locale, llm);
    expect(response.llmCallsUsed).toBe(Number(llm));
    const app = response.nextGraph.nodes.find(n => n.genUiApp)?.genUiApp;
    expect(app?.strategySource?.ir.horizonDays).toBe(days);
    const spec = parseAndNormalizeGenUiAppSpec(JSON.parse(JSON.stringify(app)))!;
    const other = recompileGenUiSpecForLocale(spec, locale === "vi" ? "en" : "vi");
    expect(other.recompiled).toBe(true);
    for (const saved of [spec, other.spec]) {
      const result = evaluateGenUiApp(saved, {}, buildGenUiMarketContext(marketPool));
      const lp = result.widgets.find(w => w.type === "historical-backtest")!;
      expect(lp.elapsedSeconds).toBe(days * day);
      expect(lp.points).toHaveLength(days + 1);
      // Flat pair, first base USD price = N+1, final price = 1. Both legs move together.
      expect(lp.points[0].strategyUsd).toBe(5000);
      expect(lp.finalStrategyUsd).toBeCloseTo(5000 / (days + 1), 2);
      expect(lp.finalBenchmarkUsd).toBe(lp.finalStrategyUsd);
    }
    const widget = spec.widgets.find(w => w.type === "historical-backtest")!;
    widget.candles.shift();
    expect(evaluateGenUiApp(spec, {}, buildGenUiMarketContext(marketPool)).widgets
      .find(w => w.type === "historical-backtest")?.points).toEqual([]);
  });

  it.each(["vi", "en"] as const)("keeps the selected replay intact and explains how to request a new period (%s)", async locale => {
    const fetcher = mockBars({ dailyCount: 91 });
    const first = await request("90", locale);
    const node = first.nextGraph.nodes.find(n => n.genUiApp)!;
    const context = {
      locale, currentGraph: first.nextGraph, sessionId: first.sessionId,
      selectedNodeId: node.id, activePoolAddress: marketPool.address,
    };
    fetcher.mockClear();
    const edit = await runAgentGenUi({ ...context, prompt: locale === "vi" ? "Đổi thành 7 ngày" : "Change to 7 days" });
    expect(edit.reply).toContain(locale === "vi" ? "backtest mới" : "new backtest");
    expect(edit.reply).not.toMatch(/PnL|slider|thanh trượt/i);
    expect(edit.nextGraph).toEqual(first.nextGraph);
    expect(calculatedHistory(node.genUiApp!).points).toHaveLength(91);
    expect(fetcher).not.toHaveBeenCalled();

    const next = await runAgentGenUi({ ...context, prompt: lpReplayPrompt("JUP/SOL", locale).replace("90", "7") });
    const spec = next.nextGraph.nodes.find(n => n.genUiApp && next.newlyAddedNodeIds.includes(n.id))!.genUiApp!;
    expect(calculatedHistory(spec).points).toHaveLength(8);
    expect(spec.executionSteps).toHaveLength(0);
  });

  it.each(["vi", "en"] as const)("reports both the requested and shorter available period without PnL (%s)", async locale => {
    mockBars({ dailyCount: 61 });
    const response = await request("90", locale);
    expect(response.reply).toContain(locale === "vi" ? "90 ngày" : "90d");
    expect(response.reply).toContain(locale === "vi" ? "60 ngày" : "60d");
    expect(response.reply).not.toMatch(/PnL|net return/i);
    const spec = response.nextGraph.nodes.find(n => n.genUiApp)!.genUiApp!;
    expect(spec.widgets.find(w => w.type === "historical-backtest")).toMatchObject({
      source: "insufficient-history", candles: [],
    });
    expect(spec.executionSteps).toHaveLength(0);
  });

  it.each(["180", "0", "1.5", "-7", "7-30", "7–30", "7 to 30", "7 hoặc 30", "7/30", "7 and 30", "7 days or 30"])("refuses unsupported %s-day requests before reading prices", async days => {
    const fetcher = mockBars({ dailyCount: 91 });
    const response = await request(days, "en");
    expect(response.reply).toMatch(/1.+90/);
    expect(response.nextGraph.nodes).toHaveLength(0);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    ["2w", "en", 14], ["2wk", "en", 14], ["2 weeks", "en", 14], ["one week", "en", 7],
    ["một tuần", "vi", 7], ["2 tuần", "vi", 14], ["1 ngày", "vi", 1],
  ] as const)("interprets %s without reverting to the starter's 90 days", async (period, locale, days) => {
    mockBars({ dailyCount: 91 });
    const res = await requestPeriod(period, locale);
    const spec = res.nextGraph.nodes.find(n => n.genUiApp)!.genUiApp!;
    expect(spec.strategySource?.ir.horizonDays).toBe(days);
    expect(calculatedHistory(spec).elapsedSeconds).toBe(days * day);
  });

  it.each(["13w", "1,000 days", "last month", "3mo", "1y", "tháng trước", "24 hours", "two or three weeks"])(
    "asks for a single exact period instead of assuming 90 days for %s", async period => {
      const fetcher = mockBars({ dailyCount: 91 });
      const res = await requestPeriod(period, "en", true);
      expect(res.reply).toMatch(/1.+90/);
      expect(res.nextGraph.nodes).toHaveLength(0);
      expect(fetcher).not.toHaveBeenCalled();
    });

  it("rejects a conflicting translation before reading any candles", async () => {
    const fetcher = mockBars({ dailyCount: 91, translatedDays: 90 });
    const response = await request("7", "en", true);
    expect(response.nextGraph.nodes).toHaveLength(0);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][0]).toContain("translator.invalid");
  });

  it("selects exactly 6N+1 four-hour bars or reports the shortfall", async () => {
    mockBars({ dailyCount: 1, fourHourCount: 55 });
    const now = Date.UTC(2026, 11, 12, 11);
    const seven = await fetchLpReplay(marketPool, now, 7);
    expect(seven.candles).toHaveLength(43);
    expect(seven.candles.at(-1)!.t - seven.candles[0].t).toBe(7 * day);
    expect(seven.candles.at(-1)!.t).toBe(Date.UTC(2026, 11, 12, 4) / 1000);
    const ten = await fetchLpReplay(marketPool, now, 10);
    expect(ten.source).toBe("insufficient-history");
    expect(ten.candles).toEqual([]);
    expect(ten.market.availableSeconds).toBe(9 * day);
  });
});

const savedReplay = async (days = 2, intraday = false) => {
  mockBars({ dailyCount: intraday ? 1 : days + 1, fourHourCount: 6 * days + 1 });
  const data = await fetchLpReplay(marketPool, Date.UTC(2026, 11, 12, 11), days);
  const ir = buildStarterFallbackIR(lpReplayPrompt("JUP/SOL", "en").replace("90", String(days)), "en");
  const { spec } = compileStrategyIR(ir, {
    ...makeEvidence(), primaryPool: marketPool, pools: [marketPool],
    ohlcvMarket: data.market, ohlcvCandles: data.candles, ohlcvSource: data.source,
  });
  return { spec, ir };
};
type SavedReplay = Awaited<ReturnType<typeof savedReplay>>["spec"];
const storedHistory = (spec: SavedReplay) => spec.widgets.find(w => w.type === "historical-backtest")!;
const calculatedHistory = (spec: SavedReplay) =>
  evaluateGenUiApp(spec, {}, buildGenUiMarketContext(marketPool)).widgets.find(w => w.type === "historical-backtest")!;
const roundTrip = (spec: SavedReplay) => parseAndNormalizeGenUiAppSpec(JSON.parse(JSON.stringify(spec)))!;

describe("LP replay provenance survives every consumer of saved plans", () => {
  it.each(["flag", "no providers", "missing snapshot label", "missing widget label", "disagree", "invented", "fallback"] as const)(
    "withholds unverified evidence through JSON, EN → VI → EN and edits (%s)", async fault => {
      const { spec, ir } = await savedReplay();
      expect(calculatedHistory(spec).points).toHaveLength(3);
      const lp = storedHistory(spec);
      const market = spec.strategySource!.market;
      if (fault === "flag") lp.isSyntheticFallback = true;
      if (fault === "no providers" || fault === "missing snapshot label") delete market.ohlcvSource;
      if (fault === "no providers" || fault === "missing widget label") delete lp.source;
      if (fault === "disagree") market.ohlcvSource = lp.source === "coingecko-pro" ? "geckoterminal-public" : "coingecko-pro";
      if (fault === "invented" || fault === "fallback") lp.source = market.ohlcvSource = fault;
      let restored = roundTrip(spec);
      for (const locale of ["en", "vi", "en", "vi", "en"] as const) {
        restored = roundTrip(recompileGenUiSpecForLocale(restored, locale).spec);
        const evaluated = calculatedHistory(restored);
        expect(evaluated.points).toEqual([]);
        expect(describeLpReplay(evaluated, locale === "vi")).not.toMatch(/PnL|\$0/);
        if (fault === "flag") expect(evaluated.isSyntheticFallback).toBe(true);
      }
      const reconstructed = reconstructEvidenceFromSpec(restored);
      const fresh = compileStrategyIR(ir, reconstructed).spec;
      const patched = rehydratePatchedSpec(stripSpecForLlmPatch(restored), restored);
      for (const edited of [fresh, patched]) {
        expect(calculatedHistory(edited).points).toEqual([]);
        expect(edited.executionSteps ?? []).toHaveLength(0);
      }
    });

  it("rejects a shortened window even if the saved duration was lost", async () => {
    const { spec } = await savedReplay(7);
    const lp = storedHistory(spec);
    delete lp.market!.requestedDays;
    lp.candles.shift();
    const edited = rehydratePatchedSpec(stripSpecForLlmPatch(spec), spec);
    for (const saved of [spec, edited]) {
      expect(calculatedHistory(roundTrip(saved)).points).toEqual([]);
    }
  });

  it.each(["missing source", "wrong source", "wrong paths"] as const)(
    "checks captured evidence in direct historical evaluation (%s)", async fault => {
      const { spec } = await savedReplay(7);
      const lp = storedHistory(spec);
      if (fault === "missing source") delete lp.source;
      if (fault === "wrong source") lp.source = "invented";
      if (fault === "wrong paths") lp.market!.paths!.pair = lp.market!.paths!.quoteUsd;
      expect(evaluateHistoricalBacktest(lp, { capitalUsd: 100 }).points).toEqual([]);
    });

  it.each(["other strategy", "missing rows", "null row", "stripped capture"] as const)(
    "rejects malformed captured LP input without the plan parser (%s)", async fault => {
      const { spec } = await savedReplay(7);
      const history = storedHistory(spec);
      if (fault === "other strategy") history.strategy = "dca";
      if (fault === "missing rows") Reflect.deleteProperty(history, "candles");
      if (fault === "null row") Reflect.set(history.candles, 2, null);
      if (fault === "stripped capture") {
        delete history.market!.paths;
        delete history.market!.through;
        delete history.market!.provider;
      }
      expect(evaluateHistoricalBacktest(history, { capitalUsd: 5000, rangePct: 15 }).points).toEqual([]);
      expect(calculatedHistory(spec).points).toEqual([]);
    });

  it.each([
    "fallback", "synthetic", "no bars", "invalid market", "missing market", "wrong price",
    "removed replay", "missing rows", "wrong strategy", "missing strategy", "different widget type", "extra history",
  ] as const)(
    "does not revive a deposit on SOL/USDC after replay corruption (%s)", async fault => {
      const pool = {
        ...SOL_POOL, address: marketPool.address,
        clmmObservation: { source: "solana-rpc", venue: "orca", slot: 1, observedAt: Date.now(),
          address: marketPool.address, baseMint: SOL_POOL.baseMint, quoteMint: SOL_POOL.quoteMint } as const,
      };
      mockBars({ pool });
      const data = await fetchLpReplay(pool);
      const ir = buildStarterFallbackIR("backtest SOL/USDC");
      const spec = compileStrategyIR(ir, {
        ...makeEvidence(), primaryPool: pool, pools: [pool], ohlcvMarket: data.market,
        ohlcvCandles: data.candles, ohlcvSource: data.source,
      }).spec;
      const flow = (app: SavedReplay) => buildExecutionFlowFromGenUi({
        genUiNode: { id: "n", title: "LP", kind: "genui-app", genUiApp: app,
          params: { ...DEFAULT_NODE_PARAMS }, poolAddress: pool.address }, pool, allPools: [pool],
      }).steps;
      expect(flow(roundTrip(spec)).some(s => s.actionKind === "lp-deposit")).toBe(true);
      const lp = storedHistory(spec);
      if (fault === "fallback") lp.source = "fallback";
      if (fault === "synthetic") lp.isSyntheticFallback = true;
      if (fault === "no bars") lp.candles = [];
      if (fault === "invalid market") lp.market!.through = -1;
      if (fault === "missing market") delete lp.market;
      if (fault === "wrong price") lp.candles[0].directQuoteUsd! *= 2;
      if (fault === "removed replay") spec.widgets = spec.widgets.filter(w => w !== lp);
      if (fault === "missing rows") Reflect.deleteProperty(lp, "candles");
      if (fault === "wrong strategy") lp.strategy = "dca";
      if (fault === "missing strategy") Reflect.deleteProperty(lp, "strategy");
      if (fault === "different widget type") Object.assign(lp, { type: "unknown" });
      if (fault === "extra history") spec.widgets.unshift({ ...lp, strategy: "dca" });
      const saved = roundTrip(spec);
      const recompiled = compileStrategyIR(ir, reconstructEvidenceFromSpec(saved)).spec;
      const patched = rehydratePatchedSpec(stripSpecForLlmPatch(saved), saved);
      for (const app of [spec, saved, recompileGenUiSpecForLocale(saved, "vi").spec, recompiled, patched]) {
        expect(flow(app)).toHaveLength(0);
        const evaluated = evaluateGenUiApp(app, {}, buildGenUiMarketContext(pool));
        expect(evaluated.executionSteps).toEqual([]);
        expect(evaluated.executionEdges).toEqual([]);
        const histories = evaluated.widgets.filter(w => w.type === "historical-backtest");
        if (!["removed replay", "different widget type", "missing rows"].includes(fault)) {
          expect(histories.length).toBeGreaterThan(0);
        }
        for (const history of histories) expect(history.points).toEqual([]);
      }
    });

  it("retains verified observations in a presentation-only patch even after the mutable IR is removed", async () => {
    const { spec } = await savedReplay(7);
    const patched = rehydratePatchedSpec(stripSpecForLlmPatch(spec), spec);
    expect(patched.strategySource).toBeUndefined();
    expect(calculatedHistory(roundTrip(patched)).points).toHaveLength(8);
  });
});

describe("UTC labels and cutoff of a saved LP replay", () => {
  it.each([false, true])("regenerates date labels from the UTC opens in seconds and milliseconds (4h=%s)", async intraday => {
    const { spec } = await savedReplay(2, intraday);
    const expected = calculatedHistory(spec);
    expect(expected.points[0].d).toBe(intraday ? "2026-12-10 04h" : "2026-12-09");
    expect(expected.points.at(-1)?.d).toBe(intraday ? "2026-12-12 04h" : "2026-12-11");
    const widget = storedHistory(spec);
    for (const [i, row] of widget.candles.entries()) {
      row.d = i === 0 ? "2099-11-10" : "1900-01-01";
      if (i % 2) row.t *= 1000;
    }
    widget.candles.reverse();
    const restored = roundTrip(spec);
    for (const candidate of [spec, restored, recompileGenUiSpecForLocale(restored, "vi").spec]) {
      expect(calculatedHistory(candidate).points).toEqual(expected.points);
    }
    expect(storedHistory(restored).candles[0].d).toBe(expected.points.at(-1)?.d);
  });

  it("identifies missing cached candles separately from a missing provider", async () => {
    const { spec } = await savedReplay(7);
    storedHistory(spec).candles = [];
    const empty = roundTrip(spec);
    for (const variant of [empty, recompileGenUiSpecForLocale(empty, "vi").spec]) {
      expect(calculatedHistory(variant)).toMatchObject({ points: [], source: "missing-intervals" });
    }
  });

  it.each([1, 3600, 86400, -86400, Number.MAX_SAFE_INTEGER])("refuses a whole series shifted by %i seconds", async delta => {
    const { spec } = await savedReplay();
    for (const bar of storedHistory(spec).candles) bar.t += delta;
    const saved = roundTrip(spec);
    for (const variant of [spec, saved, recompileGenUiSpecForLocale(saved, "vi").spec,
      rehydratePatchedSpec(stripSpecForLlmPatch(saved), saved)]) {
      const history = calculatedHistory(variant);
      expect(history.points).toEqual([]);
      expect(history.source).toBe(Math.abs(delta) === day ? "stale-history" : "invalid-candle");
      expect(describeLpReplay(history, false)).not.toContain("PnL");
    }
  });
});

describe("Cross-check of token direction and USD units at every close", () => {
  it.each([
    [{ priceFault: "last-usd" }, "price-mismatch"],
    [{ priceFault: "pair-twice" }, "price-mismatch"],
    [{ priceFault: "usd-twice" }, "price-mismatch"],
    [{ priceFault: "swapped" }, "price-mismatch"],
    [{ priceFault: "wrong-quote-mints" }, "pool-mismatch"],
    [{ quoteScale: 1.006 }, "price-mismatch"],
    [{ missingDirect: true }, "missing-quote"],
    [{ quoteError: 429 }, "rate-limited"],
    [{ quoteError: 503 }, "provider-error"],
  ] as const)("does not value the position on %j", async (options, source) => {
    mockBars(options);
    const history = await fetchLpReplay(marketPool);
    expect(history.source).toBe(source);
    expect(history.candles).toEqual([]);
  });

  it("accepts sub-0.5% cross-endpoint rounding while retaining both closing marks", async () => {
    mockBars({ quoteScale: 1.004 });
    const history = await fetchLpReplay(marketPool);
    expect(history.candles.at(-1)?.quoteUsd).toBe(100);
    expect(history.candles.at(-1)?.directQuoteUsd).toBeCloseTo(100.4, 8);
  });

  it("deduplicates requests without conflating the three price series or rounding the model input", async () => {
    const fetcher = mockBars({ quoteScale: 1.0000005 });
    const now = Date.UTC(2026, 11, 12, 11);
    const [a, b] = await Promise.all([fetchLpReplay(marketPool, now), fetchLpReplay(marketPool, now)]);
    expect(a).toEqual(b);
    expect(fetcher).toHaveBeenCalledTimes(3);
    const reads = fetcher.mock.calls.map(([url]) => new URL(url).searchParams);
    expect(reads.map(q => [q.get("token"), q.get("currency")])).toEqual([
      ["base", "token"], ["base", "usd"], ["quote", "usd"],
    ]);
    expect(new Set(reads.map(q => q.get("before_timestamp")))).toEqual(new Set(["1797033599"]));
    expect(a.candles.map(c => c.quoteUsd)).toEqual([300, 200, 100]);
    expect(a.candles.at(-1)?.directQuoteUsd).toBeCloseTo(100.00005, 8);
  });

  it("classifies a conflicting duplicate before testing either USD mark, in both orders", async () => {
    const { spec } = await savedReplay();
    const { candles } = storedHistory(spec);
    candles.push({ ...candles[0], quoteUsd: candles[0].quoteUsd! * 1.0001 });
    for (let i = 0; i < 2; i++) {
      expect(calculatedHistory(roundTrip(spec))).toMatchObject({ source: "conflicting-candles", points: [] });
      candles.reverse();
    }
  });

  it("does not imply independence when both USD series share a proportional error", async () => {
    mockBars({ priceFault: "both-usd" });
    const result = await fetchLpReplay(marketPool);
    expect(result.candles.at(-1)).toMatchObject({ baseUsd: 2, directQuoteUsd: 200, quoteUsd: 200 });
  });

  it.each(["c", "quoteUsd", "baseUsd", "directQuoteUsd", "paths", "absent"] as const)(
    "rejects a corrupted saved %s even after the locale changes", async field => {
      const { spec } = await savedReplay(7);
      const widget = storedHistory(spec);
      const row = widget.candles[2];
      if (field === "paths") widget.market!.paths!.pair = widget.market!.paths!.baseUsd;
      else if (field === "absent") delete row.directQuoteUsd;
      else {
        row[field] = row[field]! * 2;
        if (field === "c") row.h = row.c;
      }
      const restored = roundTrip(spec);
      for (const candidate of [spec, restored, recompileGenUiSpecForLocale(restored, "vi").spec]) {
        expect(calculatedHistory(candidate).points).toEqual([]);
      }
    });
});

describe("LP streamed trace and final board agree", () => {
  it.each([
    ["en", { dailyCount: 91 }, "done"],
    ["vi", { dailyCount: 91 }, "done"],
    ["vi", { status: 429 }, "rate-limited"],
    ["en", { status: 429 }, "rate-limited"],
    ["vi", { status: 503 }, "provider-error"],
    ["en", { metaQuote: SOL_POOL.quoteMint }, "pool-mismatch"],
    ["vi", { dailyCount: 31 }, "insufficient-history"],
    ["en", { dailyCount: 91, gap: true }, "missing-intervals"],
    ["en", { dailyCount: 91, stale: true }, "stale-history"],
    ["vi", { dailyCount: 91, conflict: true }, "conflicting-candles"],
    ["vi", { dailyCount: 91, priceFault: "last-usd" }, "price-mismatch"],
    ["en", { dailyCount: 91, missingDirect: true }, "missing-quote"],
  ] as const)("emits the terminal state once (%s, %j → %s)", async (locale, fault, expected) => {
    mockBars(fault);
    cachePools([marketPool]);
    const response = await POST(new NextRequest("http://localhost/api/whiteboard-plan", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        stream: true, prompt: lpReplayPrompt("JUP/SOL", locale), locale,
        currentGraph: { nodes: [], edges: [] }, activePoolAddress: marketPool.address,
      }),
    }));
    expect(response.status).toBe(200);
    const events = (await response.text()).trim().split("\n").map(s => JSON.parse(s));
    expect(events.at(-1)?.type).toBe("result");
    const result = events.at(-1).data as AgentGenUiResponse;
    const trace: AgentToolStep[] = events.filter(e => e.type === "trace" && e.step.tool === "lp_price_replay")
      .map(e => e.step);
    const done = expected === "done";
    expect(trace.map(t => t.status)).toEqual(["running", done ? "done" : "unavailable"]);
    expect(trace[0].id).toBe(trace[1].id);
    expect(result.toolTrace.find(s => s.id === trace[0].id)).toEqual(trace[1]);
    const stored = result.nextGraph.nodes.find(n => n.genUiApp)!.genUiApp!;
    const history = calculatedHistory(roundTrip(stored));
    expect(history.points).toHaveLength(done ? 91 : 0);
    if (done) {
      expect(result.reply).toContain("PnL");
      expect(trace[1].summary).toContain("91");
    } else {
      expect(history.source).toBe(expected);
      expect(trace[1].summary).toBe(unavailableReplay(expected, locale === "vi", history.market));
      expect(result.reply).toContain(trace[1].summary);
      expect(result.reply).not.toMatch(/PnL|\$0/);
    }
  });
});
