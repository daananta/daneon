import Decimal from "decimal.js";
import { evaluateSafeFormula, evaluateShockScope, type GenUiAppSpec } from "../genui-engine";
import { getLegPrimaryAsset, sameOnChainAsset } from "./assets";
import { assetShockMultiplierFormula, modeledThreshold } from "./formula-helpers";
import { StrategyIRSchema } from "./schema";

type Scope = Record<string, number>;
type Risk = {
  kind: "loss" | "health" | "range";
  label: string;
  margin: (scope: Scope) => number;
};
export type Boundary = {
  kind: Risk["kind"];
  label: string;
  shock: number;
  price: number;
  pnl: number;
};

export function lossLimit(spec: GenUiAppSpec, scope: Scope) {
  const ir = StrategyIRSchema.safeParse(spec.strategySource?.ir);
  const limit = scope.maxLossBudgetUsd ?? ir.data?.maxLossUsd;
  return limit > 0 ? { usd: limit, assumed: false } :
    { usd: Number((scope.capitalUsd * 0.1).toPrecision(10)), assumed: true };
}

export type ReserveScenario = {
  leg: string; collateral: "SOL" | "jitoSOL"; thresholdPct: number; borrowApyPct: number;
};

// The AST charges simple interest. Match the APY growth over this horizon,
// without rounding to the slider step or equating APY to quoted APR.
export function horizonApr(apyPct: number, days: number) {
  if (!(days > 0) || !Number.isFinite(days) || !Number.isFinite(apyPct) || apyPct < 0) return null;
  const years = days / 365;
  const rate = Math.expm1(Math.log1p(apyPct / 100) * years) * 100 / years;
  return Number.isFinite(rate) ? rate : null;
}

/** Scan outward from the unshocked anchor. A grid search can miss a brief crossing
 * between adjacent samples. Refine the first observed breach, never infer a safe tail. */
export function breakingPoints(spec: GenUiAppSpec, values: Scope, market: Scope, lossUsd: number, preview?: ReserveScenario) {
  const ir = StrategyIRSchema.safeParse(spec.strategySource?.ir).data;
  const symbol = spec.evaluatedSpotSymbol;
  if (!ir || !symbol || !Number.isFinite(market.spotPrice) || market.spotPrice <= 0 ||
      !Number.isFinite(lossUsd) || lossUsd <= 0) return null;
  const loans = ir.legs.filter(l => l.kind === "borrow");
  let inputs = values;
  if (preview) {
    const apr = horizonApr(preview.borrowApyPct, values.horizonDays);
    const key = loans.length > 1 ? preview.leg + "_borrowAprPct" : "borrowAprPct";
    if (apr === null || !Number.isFinite(values[key]) || !loans.some(l => l.id === preview.leg)) return null;
    inputs = { ...values, [key]: apr };
  }
  const scenario = (shock: number) => evaluateShockScope(spec, inputs, market, shock);
  const start = scenario(0);
  if (!start || !(start.capitalUsd > 0)) return null;
  const balanced = Number.isFinite(start.balShockPnl);
  const pnl = balanced ? "balShockPnl" : "netPnlUsd";
  const risks: Risk[] = [{ kind: "loss", label: "", margin: s => s[pnl] + lossUsd }];
  const terms = loans.map(leg => {
    const source = ir.legs.find(c => c.id === leg.collateralLegId);
    const asset = source && getLegPrimaryAsset(source);
    const label = `${loans.length > 1 ? leg.id + " · " : ""}${leg.protocol} · ${asset ?? "?"}/${leg.borrowAsset}`;
    const hf = leg.id + "_hf";
    const reference: ReserveScenario["collateral"] | null = asset && source && ["stake", "spot", "supply"].includes(source.kind) &&
      leg.protocol === "kamino" && sameOnChainAsset(leg.borrowAsset, "USDC")
      ? (sameOnChainAsset(asset, "jitoSOL") ? "jitoSOL" : sameOnChainAsset(asset, "SOL") ? "SOL" : null)
      : null;
    const prefix = loans.length > 1 ? leg.id + "_" : "";
    const threshold = asset ? modeledThreshold(leg, asset) : null;
    const applied = preview?.leg === leg.id;
    const active = applied ? preview.thresholdPct : threshold;
    const scale = applied && reference === preview.collateral && threshold && active &&
      active * 9.99 > threshold && active <= 100 ? active / threshold : applied ? NaN : 1;
    risks.push({ kind: "health", label, margin: s => s[hf] * scale - 1 });
    // Only the liquidation threshold changes here. The 9.99 HF cap (also used
    // for zero debt) must remain strictly above 1 after rescaling.
    const compareThreshold = (pct: number) => {
      if (applied || !reference || !threshold || !Number.isFinite(pct) || pct > 100 || pct * 9.99 <= threshold) return null;
      const test: Risk = { kind: "health", label, margin: s => s[hf] * pct / threshold - 1 };
      return firstCrossings([test], scenario, start, market.spotPrice, pnl)?.points[0] ?? null;
    };
    return { id: leg.id, label, reference, applied, apr: start[prefix + "borrowAprPct"], ltv: start[prefix + "ltvPct"],
      threshold: active, compareThreshold };
  });

  for (const lp of ir.legs) {
    if (balanced || lp.kind !== "clmm-lp" || start[lp.id + "_lpNoFee"] === 0) continue;
    const primaryPair = assetShockMultiplierFormula(lp.baseAsset, symbol) === "shockRatio" &&
      assetShockMultiplierFormula(lp.quoteAsset, symbol) === "1";
    const ratio = primaryPair ? "shockRatio" : lp.id + "_sr";
    risks.push({
      kind: "range", label: `${lp.dex} · ${lp.baseAsset}/${lp.quoteAsset}`,
      margin: s => Math.min(s[ratio] - (1 - s[lp.id + "_d"]), 1 + s[lp.id + "_u"] - s[ratio]),
    });
  }
  if (balanced && start.balLpCapitalUsd > 0) {
    const lp = spec.executionSteps?.find(s => s.amountFormula === "balLpCapitalUsd" && s.rangeLowFormula);
    if (!lp?.rangeLowFormula || !lp.rangeHighFormula) return null;
    const [lo, hi] = [lp.rangeLowFormula, lp.rangeHighFormula].map(f => evaluateSafeFormula(f, start, { strict: true }));
    if (!lo.ok || !hi.ok || lo.domainWarnings || hi.domainWarnings || lo.value <= 0 || hi.value <= 0) return null;
    risks.push({ kind: "range", label: lp.protocol,
      margin: s => Math.min(s.shockPct + lo.value, hi.value - s.shockPct) });
  }

  const result = firstCrossings(risks, scenario, start, market.spotPrice, pnl);
  return result && { ...result, terms, balanced, horizon: start.horizonDays };
}

function firstCrossings(risks: Risk[], scenario: (shock: number) => Scope | null, start: Scope, spot: number, pnl: string) {
  const points: Boundary[] = [];
  const missing = new Set(risks);
  function record(risk: Risk, shock: number, scope: Scope) {
    missing.delete(risk);
    // Calculate USD in decimal space. A floating 100 * 1.1 would exclude a wick at exactly 110.
    const price = new Decimal(spot).times(new Decimal(shock).plus(100)).div(100).toNumber();
    points.push({ kind: risk.kind, label: risk.label, shock, price, pnl: scope[pnl] });
  }
  for (const risk of risks) {
    if (!Number.isFinite(risk.margin(start))) return null;
    if (risk.margin(start) <= 0) record(risk, 0, start);
  }
  for (const direction of [-1, 1]) {
    const open = new Set(risks.filter(r => r.margin(start) > 0));
    const limit = direction === -1 ? 95 : 100;
    for (let step = 1; step <= limit && open.size; step++) {
      const current = scenario(direction * step);
      if (!current || !Number.isFinite(current[pnl])) return null;
      for (const risk of open) {
        const margin = risk.margin(current);
        if (!Number.isFinite(margin)) return null;
        if (margin > 0) continue;
        let left = step - 1, right = step, hit = current;
        for (let i = 0; i < 18; i++) {
          const mid = (left + right) / 2;
          const probe = scenario(direction * mid);
          if (!probe || !Number.isFinite(risk.margin(probe)) || !Number.isFinite(probe[pnl])) return null;
          if (risk.margin(probe) <= 0) { right = mid; hit = probe; }
          else left = mid;
        }
        record(risk, direction * right, hit);
        open.delete(risk);
      }
    }
  }
  return {
    points: points.sort((a, b) => Math.abs(a.shock) - Math.abs(b.shock)),
    missing: [...missing].map(({ kind, label }) => ({ kind, label })),
  };
}
