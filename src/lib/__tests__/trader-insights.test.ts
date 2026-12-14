import { describe, expect, it } from "vitest";
import { buildGenUiMarketContext, evaluateGenUiApp, evaluateShockScope } from "../genui-engine";
import { compileStrategyIR } from "../strategy-ir/compiler";
import { buildStarterFallbackIR } from "../strategy-ir/starter-fallback";
import { breakingPoints, lossLimit, horizonApr } from "../strategy-ir/breaking-points";
import { touchCount } from "../market-risk/threshold-history";
import { traceKpi } from "../strategy-ir/math-trace";
import { StrategyIRSchema } from "../strategy-ir/schema";
import { SOL_POOL, SOL_RAYDIUM_POOL, makeEvidence } from "./helpers/pbt-strategy-ir-arbs";

const chain = "Tôi có 10 SOL, stake Jito, vay Kamino 25% LTV, LP Orca ±10% trong 60 ngày.";
const market = buildGenUiMarketContext(SOL_POOL);
const compile = (prompt: string) => compileStrategyIR(buildStarterFallbackIR(prompt, "vi"), makeEvidence()).spec;

describe("LP fee assumptions", () => {
  const ir = buildStarterFallbackIR(chain, "vi");
  function compileWith(pools: typeof SOL_POOL[]) {
    const evidence = { ...makeEvidence(), primaryPool: SOL_RAYDIUM_POOL, pools };
    return compileStrategyIR(ir, evidence).spec;
  }

  it("uses the LP venue's fee estimate when the price anchor is on another DEX", () => {
    const spec = compileWith([SOL_RAYDIUM_POOL, SOL_POOL]);
    expect(spec.swapTargetPoolAddress).toBe(SOL_RAYDIUM_POOL.address);
    expect(spec.executionSteps?.find(s => s.action === "lp")?.poolAddress).toBe(SOL_POOL.address);
    expect(evaluateGenUiApp(spec, {}, market).values.baseAprPct).toBe(SOL_POOL.estimatedBaseApr);
    expect(evaluateGenUiApp(spec, { baseAprPct: 13 }, market).values.baseAprPct).toBe(13);
  });

  it("does not borrow fee income from a different venue, quote mint or unknown tier", () => {
    for (const pools of [[SOL_RAYDIUM_POOL], [{ ...SOL_POOL, quoteMint: SOL_POOL.baseMint }],
      [{ ...SOL_POOL, feeTierBps: null, estimatedBaseApr: null }]]) {
      expect(evaluateGenUiApp(compileWith(pools), {}, market).values.baseAprPct).toBe(0);
    }
  });
});

describe("Find my breaking point", () => {
  it("applies the selected reserve to HF and debt over the same term without changing the original plan", () => {
    const spec = compile(chain);
    const { values } = evaluateGenUiApp(spec, {}, market);
    const baseline = breakingPoints(spec, values, market, 40)!;
    const loan = baseline.terms[0];
    const live = { leg: loan.id, collateral: "jitoSOL" as const, thresholdPct: 73, borrowApyPct: 11.991 };
    const scenario = breakingPoints(spec, values, market, 40, live)!;
    const years = baseline.horizon / 365;
    const multiplier = 1.11991 ** years;
    const original = baseline.points.find(p => p.kind === "health")!;
    expect(scenario.terms[0].apr * years / 100).toBeCloseTo(multiplier - 1, 10);
    expect(scenario.points.find(p => p.kind === "health")!.price).toBeCloseTo(
      original.price * loan.threshold! / 73 * multiplier / (1 + loan.apr * years / 100), 4);
    expect(scenario.points.find(p => p.kind === "loss")!.price).toBeGreaterThan(
      baseline.points.find(p => p.kind === "loss")!.price);
    expect(breakingPoints(spec, values, market, 40)!.points).toEqual(baseline.points);
    expect(breakingPoints(spec, values, market, 40, { ...live, collateral: "SOL" })).toBeNull();
    expect(horizonApr(-1, 60)).toBeNull();
    expect(horizonApr(10, 0)).toBeNull();
  });
  it("uses the strategy AST for loss, HF and both LP bounds without mutating the scenario", () => {
    const spec = compile(chain);
    const { scope, values } = evaluateGenUiApp(spec, { shockPct: -20 }, market);
    const loss = lossLimit(spec, scope);
    expect(loss).toEqual({ usd: 142.5, assumed: true });
    const scan = breakingPoints(spec, values, market, loss.usd);
    expect(scan?.terms[0]).toMatchObject({ threshold: 80, reference: "jitoSOL", ltv: 25 });
    expect(scan?.points.filter(p => p.kind === "range").map(p => p.shock)).toEqual([-10, 10]);
    const hf = scan!.points.find(p => p.kind === "health")!;
    const adjusted = scan!.terms[0].compareThreshold(72)!;
    expect(adjusted.shock).toBeGreaterThan(hf.shock);
    expect(adjusted.price).toBeCloseTo(hf.price * 80 / 72, 4);
    expect(scan!.terms[0].compareThreshold(0)).toBeNull();
    expect(hf.shock).toBeLessThan(-65);
    expect(hf.shock).toBeGreaterThan(-72);
    expect(hf.price).toBeCloseTo(142.5 * (1 + hf.shock / 100), 7);
    const at = (shockPct: number) => evaluateShockScope(spec, values, market, shockPct)!;
    expect(at(hf.shock).borrow_kamino_hf).toBeLessThanOrEqual(1);
    expect(at(hf.shock + 0.0001).borrow_kamino_hf).toBeGreaterThan(1);
    const lossPoint = scan!.points.find(p => p.kind === "loss")!;
    // At the LP edge accrued fees switch off. A breach can jump past the budget.
    expect(lossPoint.shock).toBeCloseTo(-10, 5);
    expect(lossPoint.pnl).toBeLessThan(-loss.usd);
    expect(at(lossPoint.shock + 0.0001).netPnlUsd).toBeGreaterThan(-loss.usd);
    const smooth = breakingPoints(spec, values, market, 75)!;
    expect(smooth.points.find(p => p.kind === "loss")!.pnl).toBeCloseTo(-75, 3);
    expect(values.shockPct).toBe(-20);
    expect(at(-20).netPnlUsd).toBeCloseTo(scope.netPnlUsd, 8);
    const changed = breakingPoints(spec, { ...values, rangePct: 6, ltvPct: 50 }, market, loss.usd)!;
    expect(changed.points.filter(p => p.kind === "range").map(p => p.shock)).toEqual([-6, 6]);
    expect(changed.points.find(p => p.kind === "health")!.shock).toBeGreaterThan(hf.shock);
    const unlevered = breakingPoints(spec, { ...values, ltvPct: 0 }, market, loss.usd)!;
    expect(unlevered.points.map(p => p.kind)).toEqual(["loss"]);
    expect(unlevered.terms[0].compareThreshold(72)).toBeNull();
  });

  it("rejects invalid inputs and broken formulas instead of assuming a zero threshold", () => {
    const spec = compile(chain);
    const { values } = evaluateGenUiApp(spec, {}, market);
    expect(breakingPoints(spec, values, market, NaN)).toBeNull();
    expect(breakingPoints(spec, values, { ...market, spotPrice: 0 }, 100)).toBeNull();
    expect(evaluateShockScope(spec, values, market, -96)).toBeNull();
    expect(breakingPoints({ ...spec, computed: [{ key: "netPnlUsd", formula: "missing * 2" }] },
      values, market, 100)).toBeNull();
  });
});

it("uses the Balanced scenario PnL, leaving the crash optimizer and allocation fixed", () => {
  const ir = StrategyIRSchema.parse({ mode: "strategy", locale: "vi", maxLossUsd: 300,
    capital: { amount: 3000, denomination: "usd", symbol: "USDC" }, crashShockPct: -40, legs: [] });
  const spec = compileStrategyIR(ir, makeEvidence()).spec;
  const { scope, values } = evaluateGenUiApp(spec, {}, market);
  expect(lossLimit(spec, scope)).toEqual({ usd: 300, assumed: false });
  const scan = breakingPoints(spec, values, market, 150);
  expect(scan?.balanced).toBe(true);
  expect(scan?.points.filter(p => p.kind === "range").map(p => p.shock)).toEqual([-22, 22]);
  const crossing = scan!.points.find(p => p.kind === "loss")!;
  const stressed = evaluateShockScope(spec, values, market, crossing.shock)!;
  expect(stressed.balShockPnl).toEqual(crossing.pnl);
  expect(stressed.balLpCapitalUsd).toEqual(scope.balLpCapitalUsd);
  expect(stressed.balCrashLossUsd).toEqual(scope.balCrashLossUsd);
  expect(stressed.balShockPnl).toBeLessThanOrEqual(-150);
  expect(scope.shockPct).toBe(-40);
});

it("traces every KPI at the edited input and rejects a tampered intermediate or a cycle", () => {
  const spec = compile(chain);
  const { scope, widgets } = evaluateGenUiApp(spec, { ltvPct: 34 }, market);
  let checked = 0;
  spec.widgets.forEach((w, index) => {
    const grid = widgets[index];
    if (w.type !== "kpi-grid" || grid.type !== "kpi-grid") return;
    w.items.forEach((kpi, i) => {
      const result = traceKpi(spec, scope, kpi.formula, grid.items[i].value);
      expect(result, kpi.label).not.toBeNull();
      checked++;
    });
  });
  expect(checked).toBeGreaterThanOrEqual(4);
  const trace = traceKpi(spec, scope, "netPnlUsd", scope.netPnlUsd)!;
  expect(trace.root).toBe("netEquityUsd - capitalUsd");
  expect(trace.operands).toContainEqual(expect.objectContaining({ key: "ltvPct", value: 34, changed: true }));
  expect(trace.substituted).toBe("(" + scope.netEquityUsd + ") - (" + scope.capitalUsd + ")");
  expect(traceKpi(spec, { ...scope, totalDebtUsd: 0 }, "netPnlUsd", scope.netPnlUsd)).toBeNull();
  expect(traceKpi({ ...spec, computed: [{ key: "a", formula: "a" }] }, { a: 1 }, "a", 1)).toBeNull();
});

it("counts prices exactly on a USD range edge without rounding adjacent wicks into the range", () => {
  const spec = compile(chain);
  const hundred = { ...market, spotPrice: 100, price: 100 };
  const { values } = evaluateGenUiApp(spec, {}, hundred);
  const upper = breakingPoints(spec, values, hundred, 100)!.points.find(p => p.kind === "range" && p.shock > 0)!;
  const bars = Array.from({ length: 90 }, (_, i) => ({ time: i * 86400, low: 90, high: 108 + i % 6, close: 100 }));
  expect(touchCount(bars, upper.price, "up")).toBe(60);
  expect(upper.price).toBe(110);
  expect(touchCount([{ ...bars[0], high: 109.99999999 }], upper.price, "up")).toBe(0);
});
