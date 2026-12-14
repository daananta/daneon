import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { MarketEvidence } from "@/components/terminal/right-panel/MarketEvidence";
import { matchRoute, sellCoverage } from "../market-risk/route-exposure";
import { evaluateMarket } from "../market-risk/evaluate";
import type { PoolEvidence } from "../market-risk/liquidity-flow";
import { SOL_MINT, USDC_MINT } from "../solana-assets";
import recorded from "../replay/punch-market.json";

const now = Date.parse(recorded.asOf);
const pool: PoolEvidence = {
  ...recorded.selected.pool, source: "coingecko-pro",
  activity: { ...recorded.selected.pool.activity, changePct: 0 },
};
const quote = "HNPsPeDXAPN5keviUiJjzpGfATPNZb5PKpxtg1ex6kLp";
const sample = (count: number, flagged: number) => ({
  ...recorded.selected.tape, source: "coingecko-pro" as const, count, flagged, observedAt: now, last: now,
});
const market = {
  poolAddress: pool.address, poolQuoteMint: pool.quote, dex: "PumpSwap",
  request: { intent: { inputMint: USDC_MINT, outputMint: pool.base, amountRaw: "100000000", slippageBps: 50 },
    baseDecimals: 6, quoteDecimals: 6, minimumRaw: "1" },
};

function comparison(chartCount: number, chartFlags: number, count: number, flags: number, age = 0) {
  const route = { ...pool, address: quote, dex: "meteora", tape: { ...sample(count, flags), observedAt: now - age } };
  const hop = { ammKey: quote, inputMint: pool.base, outputMint: pool.quote, dexLabel: "Meteora" };
  const report = evaluateMarket(pool, [{ entry: null, exit: { routePlan: [hop] } }],
    { pool, holders: null, tape: sample(chartCount, chartFlags) }, [route], now);
  const html = renderToStaticMarkup(createElement(MarketEvidence, { market, report: { ...report, loading: false, now } }));
  return { html, report };
}

it.each([[300, 40, 3], [40, 300, 51]])("keeps the exit sample separate from %i chart trades", (chart, count, flags) => {
  const { html, report } = comparison(chart, 0, count, flags);
  expect(html).toContain(`${flags} of ${count} swaps flagged`);
  expect(html).toContain("Exit route");
  expect(html).not.toContain("in the selected pool");
  expect(report.sizes[0].exitSignal).toMatchObject({ pool: quote, value: flags, count, observedAt: now, source: "coingecko-pro" });
});

it("retains separate chart and route flags and drops expired samples", () => {
  const { html, report } = comparison(300, 18, 40, 3);
  expect(html).toContain("PumpSwap · 18 of 300 swaps flagged");
  expect(report.sizes[0].exitSignal).toMatchObject({ value: 3, count: 40, pool: quote });
  expect(comparison(300, 0, 40, 3, 120000).report.sizes[0].exitSignal).toBeNull();
});

it("shows the actual exit warning and its provider on the ticket even when the chart has a different alert", () => {
  const { report } = comparison(300, 18, 40, 3);
  const compact = () => renderToStaticMarkup(createElement(MarketEvidence, {
    market, compact: true, report: { ...report, loading: false, now },
  }));
  expect(compact()).toContain("Exit route · 3 of 40 swaps flagged");
  expect(compact()).toContain("CoinGecko Pro · Partial · Review exit");
  expect(compact()).not.toContain("18 of 300");
  const signal = report.sizes[0].exitSignal;
  if (signal?.kind !== "flagged") throw Error("Expected exit sample");
  signal.source = "geckoterminal-public";
  expect(compact()).toContain("GeckoTerminal · Partial · Review exit");
  expect(compact()).not.toContain("CoinGecko Pro");
});

it("never attributes an unavailable market review to a data provider", () => {
  const empty = evaluateMarket(pool, [{ entry: null, exit: null }], null, [], now);
  const html = renderToStaticMarkup(createElement(MarketEvidence, {
    market, compact: true, report: { ...empty, loading: false, now },
  }));
  expect(html).toContain("Market data unavailable");
  expect(html).not.toMatch(/CoinGecko|GeckoTerminal|Review exit/);
});

it("keeps WSOL distribution visible without describing it as native SOL ownership", () => {
  const holders = { source: pool.source, top10: 59.4656, observedAt: now, updatedAt: now };
  const wrapped = { ...pool, base: SOL_MINT, quote: USDC_MINT };
  const report = evaluateMarket(wrapped, [], { pool: wrapped, holders, tape: null }, [], now);
  expect(report.holders?.top10).toBe(59.4656);
  expect(report.common.map(s => s.kind)).not.toContain("top10");
  const other = evaluateMarket(pool, [], { pool, holders, tape: null }, [], now);
  expect(other.common.map(s => s.kind)).toContain("top10");
});

it("distinguishes a matched pool address from usable sell TVL", () => {
  const hop = { ammKey: pool.address, inputMint: pool.base, outputMint: pool.quote, dexLabel: "PumpSwap" };
  const matched = matchRoute([hop, { ...hop, ammKey: quote }], [pool], now);
  expect(sellCoverage(matched)).toEqual({ total: 2, tvl: 1, estimates: 0 });
  for (const reserve of [0, null, -1, NaN, Infinity]) {
    const noDepth = matchRoute([hop], [{ ...pool, reserve }], now);
    expect(noDepth[0].pool).toBeTruthy();
    expect(sellCoverage(noDepth)).toEqual({ total: 1, tvl: 0, estimates: 0 });
  }
});
