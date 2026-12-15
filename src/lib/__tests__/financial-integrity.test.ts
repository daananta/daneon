import { solAuditFixture } from "./helpers/token-audit-fixture";
import { describe, expect, it } from "vitest";
import { DEFAULT_NODE_PARAMS } from "@/whiteboard/layout";
import { buildExecutionFlowFromGenUi } from "../execution-flow";
import { completeGraph, executionIssue, projectionReason } from "../strategy-ir/execution-availability";
import { buildGenUiMarketContext, evaluateGenUiApp, parseAndNormalizeGenUiAppSpec, type GenUiAppSpec } from "../genui-engine";
import { compileStrategyIR, validateStrategyIR, type StrategyIR } from "../strategy-ir";
import { groundPlannerRates, mismatch } from "../harness/intent-check";
import { readIntent } from "../harness/intent";
import { JITOSOL_POOL, makeEvidence, SOL_POOL } from "./helpers/pbt-strategy-ir-arbs";

const funding = { source: "wallet", weightPct: 100 } as const;
const spot = { kind: "spot", id: "buy", asset: "SOL", funding } as const;
const base: StrategyIR = validateStrategyIR({
  mode: "strategy", locale: "en", capital: { symbol: "USDC", denomination: "usd", amount: 10000 },
  legs: [spot], horizonDays: 30,
}).ir!;
const evaluate = (ir: StrategyIR, values: Record<string, number> = {}) => {
  const { spec, primary } = compileStrategyIR(ir, makeEvidence());
  expect(spec.mathAudit?.verified).toBe(true);
  return evaluateGenUiApp(spec, values, buildGenUiMarketContext(primary.pool));
};

describe("Strategy evidence and accounting", () => {
  it("uses the LST mint for a buy and the LST mark for existing capital", () => {
    const ir: StrategyIR = { ...base, mode: "token-audit", legs: [{ ...spot, asset: "jitoSOL" }] };
    const compiled = compileStrategyIR(ir, makeEvidence());
    expect(compiled.primary.mint).toBe(JITOSOL_POOL.baseMint);
    expect(compiled.spec.executionSteps?.[0].outputMint).toBe(JITOSOL_POOL.baseMint);
    expect(() => compileStrategyIR(ir, { ...makeEvidence(), pools: [SOL_POOL], poolsByMint: {} })).toThrow(/jitoSOL/i);
    expect(evaluate({ ...base, capital: { amount: 10, denomination: "token", symbol: "jitoSOL" } }).scope.capitalUsd).toBeCloseTo(1582, 6);
  });
  it.each([1, 2])("blocks overlapping loans even in direct compilation, loops=%i", loopIterations => {
    const debt = { kind: "borrow", id: "loan", borrowAsset: "USDC", protocol: "kamino",
      ltvPct: 60, loopIterations, collateralLegId: "buy" } as const;
    const ir: StrategyIR = { ...base, leverageAllowed: true, legs: [spot, debt, { ...debt, id: "second" }] };
    expect(validateStrategyIR(ir).ok).toBe(false);
    expect(() => compileStrategyIR(ir, makeEvidence())).toThrow(/multiple loans/);
  });
  it.each([["sl", -10, 8550, "slLossUsd"], ["tp", 20, 11400, "tpProfitUsd"]] as const)(
    "uses the same post-impact quantity at %s for KPI, portfolio and sale", (side, shockPct, proceeds, key) => {
      const ev = evaluate({ ...base, mode: "token-audit", legs: [{ ...spot, stopLossPct: 10, takeProfitPct: 20 }] },
        { slippagePct: 5, shockPct });
      expect(ev.computed["buy_" + key]).toBeCloseTo(proceeds - 10000, 6);
      expect(ev.computed.netPnlUsd).toBeCloseTo(proceeds - 10000, 6);
      expect(ev.executionSteps.find(s => s.id === "step_buy_" + side)?.amountUsd).toBeCloseTo(proceeds, 6);
      expect(ev.executionEdges.find(e => e.to === "step_buy_" + side)?.amountUsd).toBeCloseTo(proceeds, 6);
    });
  it("checks stated LP APR and discards unstated planner rates", () => {
    const prompt = "Model 10000 USDC in Orca LP SOL/USDC ±10% for 30 days";
    const ir: StrategyIR = { ...base, legs: [{ kind: "clmm-lp", id: "lp", baseAsset: "SOL",
      quoteAsset: "USDC", dex: "orca", lowerPct: 10, upperPct: 10, poolAprPct: 250, funding }] };
    const intent = readIntent(prompt + ", assume LP APR 5%.", "en");
    expect(mismatch(intent, ir)).toBe("lp_apr");
    expect(evaluate(groundPlannerRates(intent, ir)).values.baseAprPct).toBe(5);
    expect(evaluate(groundPlannerRates(readIntent(prompt, "en"), ir)).values.baseAprPct).toBe(SOL_POOL.estimatedBaseApr);
  });
});

function flow(spec: GenUiAppSpec, pool: typeof SOL_POOL | null = SOL_POOL) {
  return buildExecutionFlowFromGenUi({
    genUiNode: { id: "n", title: "Plan", kind: "genui-app", genUiApp: spec, params: { ...DEFAULT_NODE_PARAMS }, poolAddress: SOL_POOL.address },
    pool, allPools: [SOL_POOL], isVi: false,
  });
}

describe("Whole-plan execution boundary", () => {
  const stake = { id: "stake", kind: "stake", protocol: "jito", apyPct: 0,
    inputAsset: "SOL", outputAsset: "jitoSOL", funding } as const;
  const child = (sharePct: number, legId = "buy") => ({ source: "leg", legId, sharePct } as const);
  const reserve = (sharePct: number, i: number) => ({
    id: "cash" + i, kind: "reserve", asset: "USDC", funding: child(sharePct),
  } as const);
  it("retains one basis point and rejects overdraws instead of rounding them away", () => {
    const plan = (shares: number[]) => ({ ...base, legs: [spot, ...shares.map(reserve)] });
    const residual = evaluate(plan([99.99]));
    expect(residual.computed.buy_val).toBeCloseTo(1, 8);
    expect(residual.computed.netEquityUsd).toBeCloseTo(10_000, 8);
    expect(evaluate(plan([33.334, 33.333, 33.333])).computed.netEquityUsd).toBeCloseTo(10_000, 8);
    expect(validateStrategyIR(plan([99.99, 0.02])).ok).toBe(false);
    expect(() => compileStrategyIR(plan([99.99, 0.02]), makeEvidence())).toThrow(/sharePct/);
    const loan = { id: "loan", kind: "borrow", protocol: "kamino", borrowAsset: "USDC", borrowAprPct: 0,
      collateralLegId: spot.id, ltvPct: 50 } as const;
    const ev = evaluate({ ...base, leverageAllowed: true, legs: [spot, loan, { ...reserve(100, 1), funding: child(99.99, "loan") }] });
    expect(ev.computed.loan_cashHeld).toBeCloseTo(0.5, 8);
    expect(ev.computed.netEquityUsd).toBeCloseTo(10_000, 8);
  });
  it.each([8, 9, 10])("accounts for all %i wallet branches after automatic swaps or none", n => {
    const w = Math.floor(100 / n);
    const legs = Array.from({ length: n }, (_, i) => ({ ...stake, id: "stake" + i,
      funding: { ...funding, weightPct: i === n - 1 ? 100 - (n - 1) * w : w } }));
    const { spec, replySummary } = compileStrategyIR({ ...base, legs }, makeEvidence());
    const ev = evaluate({ ...base, legs });
    expect(ev.computed.netEquityUsd).toBeCloseTo(10000, 6);
    if (n === 8) {
      expect(ev.executionSteps).toHaveLength(16);
      expect(ev.executionSteps.filter(s => s.action === "stake").reduce((sum, s) => sum + s.amountUsd, 0)).toBe(10000);
      const steps = spec.executionSteps!, edges = spec.executionEdges!;
      expect(completeGraph(steps, edges)).toBe(true);
      expect(completeGraph([...steps, { ...steps[0], id: "extra" }], edges)).toBe(false);
      const extraEdges = edges.map((e, i) => ({ ...e, id: "added-" + i }));
      expect(completeGraph(steps, [...edges, ...extraEdges])).toBe(true);
      expect(completeGraph(steps, [...edges, ...edges])).toBe(false);
      const remaining = steps.slice(0, -2);
      const partial = { ...spec, executionSteps: remaining, executionEdges: edges.filter(e => remaining.some(s => s.id === e.to)) };
      expect(flow(partial).steps).toEqual([]);
      expect(completeGraph(steps, [...edges, ...edges, edges[0]])).toBe(false);
    } else {
      expect(spec.projectionOnly).toBe("coverage");
      expect(spec.executionSteps).toEqual([]);
      expect(flow(spec).steps).toEqual([]);
      expect(replySummary).toMatch(/Analysis only/);
    }
  });
  it("preserves an inspectable loop model but never schedules a loan against future collateral", () => {
    const compiled = compileStrategyIR({ ...base, leverageAllowed: true, legs: [stake, {
      kind: "borrow", protocol: "kamino", borrowAsset: "USDC", id: "loan", collateralLegId: stake.id,
      ltvPct: 60, loopIterations: 2,
    }] }, makeEvidence());
    expect(compiled.spec.executionEdges?.some(e => e.kind === "loop-back")).toBe(true);
    expect(compiled.spec.projectionOnly).toBe("loop");
    expect(flow(compiled.spec).steps).toHaveLength(0);
    const saved = parseAndNormalizeGenUiAppSpec(JSON.parse(JSON.stringify(compiled.spec)))!;
    expect(flow(saved).steps).toHaveLength(0);
    const normal = compileStrategyIR(base, makeEvidence()).spec;
    expect(flow(normal).steps.length).toBeGreaterThan(0);
    expect(flow({ ...normal, mathAudit: undefined }).steps).toHaveLength(0);
    const swapped = normal.executionSteps!.map(s => ({ ...s, outputMint: JITOSOL_POOL.baseMint }));
    expect(flow({ ...normal, executionSteps: swapped }).steps).toHaveLength(0);
    const old = { ...normal, strategySource: { ...normal.strategySource!, planVersion: undefined } };
    expect(flow(old).steps).toHaveLength(0);
  });
  it("rechecks the exact USDC order, mint evidence and quote age after a Token Check stays open", () => {
    const ir = { ...base, mode: "token-audit" } as const;
    expect(executionIssue(compileStrategyIR(ir, makeEvidence()).spec, SOL_POOL)).toBe("identity");
    const now = Date.now();
    const { evidence, onChain, quote } = solAuditFixture(SOL_POOL, base.capital.amount, now);
    const spec = compileStrategyIR(ir, evidence).spec;
    const steps = flow(spec).steps;
    expect(steps).toHaveLength(spec.executionSteps!.length + 1);
    expect(steps[0].protocol).toBe("solana-audit");
    expect(steps[1]).toMatchObject({ protocol: "jupiter", outputMint: SOL_POOL.baseMint, amountUsd: 10000 });
    const loaded = parseAndNormalizeGenUiAppSpec(JSON.parse(JSON.stringify(spec)))!;
    expect(executionIssue(loaded, SOL_POOL, now + 29_999)).toBeUndefined();
    expect(executionIssue(loaded, SOL_POOL, now + 30_000)).toBe("stale");
    expect(executionIssue(loaded, SOL_POOL, now - 1)).toBe("stale");
    onChain.decimals = 6;
    expect(executionIssue(spec, SOL_POOL, now)).toBe("identity");
    onChain.decimals = 9;
    quote.inAmount = "10000000001";
    expect(flow(spec).steps).toHaveLength(0);
  });
  it("binds restored execution to the input contract, formula set, mints, venue and original observation", () => {
    const spec = compileStrategyIR(base, makeEvidence()).spec;
    const loaded = parseAndNormalizeGenUiAppSpec(JSON.parse(JSON.stringify(spec)))!;
    expect(loaded).toBeTruthy();
    expect(projectionReason(loaded)).toBeUndefined();
    const origin = SOL_POOL.observation!.observedAt;
    expect(executionIssue(loaded, SOL_POOL, origin + 119_999)).toBeUndefined();
    expect(executionIssue(loaded, SOL_POOL, origin + 120_000)).toBe("stale");
    expect(flow(loaded).steps.length).toBeGreaterThan(0);
    expect(flow(loaded, { ...SOL_POOL, quoteMint: JITOSOL_POOL.baseMint }).steps).toHaveLength(0);
    expect(flow(loaded, { ...SOL_POOL, dexId: "other" }).steps).toHaveLength(0);
    expect(flow(loaded, null).steps).toHaveLength(0);
    const copy = () => structuredClone(loaded);
    const broken = copy();
    broken.computed![0].formula = "100000";
    expect(flow(broken).steps).toHaveLength(0);
    const over = copy();
    over.inputs[0].max *= 10;
    expect(flow(over).steps).toHaveLength(0);
    const changed = copy();
    changed.evaluatedSpotMint = JITOSOL_POOL.baseMint;
    expect(flow(changed).steps).toHaveLength(0);
    for (const observedAt of [0, Date.now() - 120_000, Date.now() + 300_000]) {
      const primaryPool = { ...SOL_POOL, observation: observedAt ? { ...SOL_POOL.observation!, observedAt } : undefined };
      const delayed = compileStrategyIR(base, { ...makeEvidence(), primaryPool }).spec;
      expect(projectionReason(delayed)).toBe("stale");
      expect(flow(delayed).steps).toHaveLength(0);
    }
  });
  it.each([1, 50, 100])("never spends an LP exit as a single token at %i%%", share => {
    const ir: StrategyIR = { ...base, legs: [{ kind: "clmm-lp", id: "lp", baseAsset: "SOL", quoteAsset: "USDC",
      dex: "orca", lowerPct: 10, upperPct: 10, poolAprPct: 0, funding },
      { ...spot, asset: "PAXG", funding: child(share, "lp") }] };
    const { spec } = compileStrategyIR(ir, makeEvidence());
    expect(spec.projectionOnly).toBe("lp-output");
    expect(spec.executionSteps).toEqual([]);
    expect(flow(spec).steps).toHaveLength(0);
    expect(evaluate(ir).computed.netEquityUsd).toBeCloseTo(10000, 6);
  });
  it.each(["pumpswap", "raydium-cpmm", "meteora-dlmm", "meteora-damm", "orca-cpmm"])("never infers a Whirlpool route from %s", dexId => {
    const primaryPool = { ...SOL_POOL, dexId };
    const { spec } = compileStrategyIR({ ...base, legs: [], maxLossUsd: 1000 }, { ...makeEvidence(), primaryPool });
    expect(spec.projectionOnly).toBe("venue");
    expect(spec.executionSteps).toEqual([]);
    expect(flow(spec).steps).toHaveLength(0);
    expect(spec.swapTargetPoolAddress).toBeUndefined();
  });
  it("keeps unverified Meteora DLMM projections off execution and emits Meteora steps once verified", () => {
    const primaryPool = { ...SOL_POOL, dexId: "meteora-dlmm", clmmObservation: undefined };
    const { spec } = compileStrategyIR({ ...base, legs: [], maxLossUsd: 1000 }, { ...makeEvidence(), primaryPool });
    expect(spec.executionSteps).toEqual([]);
    expect(spec.projectionOnly).toBe("venue");
    expect(spec.swapTargetPoolAddress).toBeUndefined();
    expect(flow(spec, primaryPool).steps).toHaveLength(0);

    const verifiedPool = {
      ...primaryPool,
      clmmObservation: {
        source: "solana-rpc" as const,
        venue: "meteora" as const,
        address: primaryPool.address,
        baseMint: primaryPool.baseMint,
        quoteMint: primaryPool.quoteMint,
        slot: 300_000_000,
        observedAt: Date.now(),
      },
    };
    const ev = makeEvidence();
    const verified = compileStrategyIR(
      { ...base, legs: [], maxLossUsd: 1000 },
      { ...ev, primaryPool: verifiedPool, pools: [verifiedPool, ...ev.pools.filter(p => p.address !== verifiedPool.address)] },
    ).spec;
    expect(verified.projectionOnly).toBeUndefined();
    expect(verified.executionSteps?.filter(s => s.action === "lp")).toMatchObject([{
      protocol: "meteora", title: expect.stringContaining("Meteora DLMM"), deepLinkUrl: "https://app.meteora.ag/dlmm",
    }]);
    expect(verified.executionSteps?.some(s => s.protocol === "orca" || s.title.includes("Orca Whirlpool"))).toBe(false);
  });
});

describe("stable capital units", () => {
  const ir: StrategyIR = { ...base, capital: { symbol: "USDC", amount: 100, denomination: "token" } };
  const cash = { ...SOL_POOL, baseSymbol: "USDC", baseMint: SOL_POOL.quoteMint, priceUsd: 0.72,
    quoteMint: SOL_POOL.baseMint, quoteSymbol: "SOL", address: "usdc", name: "USDC / SOL" };
  it.each([[SOL_POOL, cash], [{ ...SOL_POOL, quotePriceUsd: 0.72 }, null]] as const)(
    "marks the exact quantity even when only the quote side is priced", (pool, stablePool) => {
      const evidence = { ...makeEvidence(), primaryPool: pool, pools: stablePool ? [pool, stablePool] : [pool], poolsByMint: {} };
      const { spec, replySummary } = compileStrategyIR(ir, evidence);
      const value = evaluateGenUiApp(spec, {}, buildGenUiMarketContext(pool));
      expect(value.scope.capitalQty).toBe(100);
      expect(value.scope.capitalUsd).toBeCloseTo(72, 10);
      expect(replySummary).toContain("1 USDC = $0.72");
      expect(spec.projectionOnly).toBe("funding");
      const usd = compileStrategyIR({ ...ir, capital: { ...ir.capital, denomination: "usd" } }, evidence);
      expect(evaluateGenUiApp(usd.spec, {}, buildGenUiMarketContext(pool)).scope.capitalUsd).toBe(100);
      expect(usd.spec.projectionOnly).toBe("funding");
      expect(flow(usd.spec).steps).toHaveLength(0);
    });
  it("keeps above-peg marks and refuses to turn an expired or future mark into a parity assumption", () => {
    const premium = { ...cash, priceUsd: 1.04 };
    const { spec } = compileStrategyIR(ir, { ...makeEvidence(), pools: [SOL_POOL, premium] });
    expect(evaluateGenUiApp(spec, {}, buildGenUiMarketContext(SOL_POOL)).scope.capitalUsd).toBe(104);
    expect(spec.projectionOnly).toBe("funding");
    for (const observedAt of [Date.now() - 130_000, Date.now() + 30_000]) {
      const stale = { ...cash, observation: { source: "geckoterminal-public" as const, observedAt } };
      expect(() => compileStrategyIR(ir, { ...makeEvidence(), pools: [SOL_POOL, stale] })).toThrow(/USDC/);
    }
  });
  it("labels nominal parity and refuses another mint with the same stable ticker", () => {
    const result = compileStrategyIR(ir, { ...makeEvidence(), pools: [SOL_POOL, { ...cash, baseMint: JITOSOL_POOL.baseMint }] });
    expect(result.replySummary).toContain("1 USDC = $1 (assumed)");
  });
});

describe("LP coefficients survive compilation and saving at full precision", () => {
  it("derives the fee curve from the same 20% reference band at 15%", () => {
    const ir: StrategyIR = { ...base, legs: [{ kind: "clmm-lp", id: "lp", baseAsset: "SOL", quoteAsset: "USDC",
      dex: "orca", lowerPct: 15, upperPct: 15, poolAprPct: 45, funding }] };
    const unit = (width: number) => 2 - Math.sqrt(1 - width) - 1 / Math.sqrt(1 + width);
    const expected = 260 / (1 + (260 / 45 - 1) * unit(0.15) / unit(0.20));
    expect(evaluate(ir).computed.lp_effApr).toBeCloseTo(expected, 10);
  });
  it("matches the balanced sleeve inventory, crash KPI and graph to less than one cent", () => {
    const capital = 1_000_000;
    const ir: StrategyIR = { ...base, capital: { ...base.capital, amount: capital }, maxLossUsd: 150000,
      legs: [], crashShockPct: -30 };
    const { spec } = compileStrategyIR(ir, makeEvidence());
    const saved = parseAndNormalizeGenUiAppSpec(JSON.parse(JSON.stringify(spec)))!;
    expect(saved).toBeTruthy();
    const result = evaluateGenUiApp(saved, {}, buildGenUiMarketContext(SOL_POOL));
    expect(result.formulaErrors).toEqual([]);
    const c = result.computed;
    expect(c.balLpCapitalUsd).toBeGreaterThan(0);
    const a = Math.sqrt(0.78), b = Math.sqrt(1.22);
    const liquidity = c.balLpCapitalUsd / (2 - a - 1 / b);
    const baseUsd = liquidity * (1 - 1 / b);
    const lower = liquidity * (1 / a - 1 / b) * 0.7;
    const crash = lower - c.balLpCapitalUsd - 0.03 * c.balGoldCapitalUsd;
    expect.soft(c.balLpBaseEntryUsd).toBeCloseTo(baseUsd, 4);
    expect.soft(c.balCrashLossUsd).toBeCloseTo(crash, 4);
    expect.soft(c.balShockPnl).toBeCloseTo(crash, 4);
    expect(c.balLpCapitalUsd + c.balGoldCapitalUsd + c.balUsdcCapitalUsd).toBeCloseTo(capital, 6);
  });
});
