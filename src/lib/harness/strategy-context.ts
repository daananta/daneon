import { randomUUID } from "node:crypto";
import { buildGenUiMarketContext, evaluateGenUiApp, formatGenUiValue, type GenUiAppSpec } from "@/lib/genui-engine";
import { selectedSimulation } from "@/lib/genui/planner-context";
import type { AgentGenUiRequest } from "@/lib/genui/types";
import { globalSingleton } from "@/lib/server-state";
import { sameOnChainAsset } from "@/lib/strategy-ir/assets";
import { compileStrategyIR } from "@/lib/strategy-ir/compiler";
import { mergePreservedGenUiValues } from "@/lib/strategy-ir/graph-builder";
import { preservePresentation, reconstructEvidenceFromSpec } from "@/lib/strategy-ir/recompile";
import type { StrategyIR } from "@/lib/strategy-ir/schema";
import { validateStrategyIR } from "@/lib/strategy-ir/validator";
import type { WhiteboardNodeItem } from "@/whiteboard/types";
import type { HarnessSession } from "./session-store";
import type { Intent } from "./intent";

type Revision = { spec: GenUiAppSpec; at: number; previous?: { id: string; values: Record<string, number> } };
// Same scope, expiry and eviction as session-store. The browser selects a revision
// and slider values. It cannot provide the price, evidence or formulas for advice.
const sessions = globalSingleton("strategyContext", () => new WeakMap<HarnessSession, Map<string, Revision>>());

export function rememberStrategy(session: HarnessSession, spec: GenUiAppSpec, previous?: Revision["previous"], at = Date.now()) {
  if (!spec.strategySource || !spec.mathAudit?.verified) return;
  const revisions = sessions.get(session) ?? new Map<string, Revision>();
  const id = "sim_" + randomUUID();
  spec.specId = id;
  revisions.set(id, { spec: structuredClone(spec), at, previous });
  if (revisions.size > 6) revisions.delete(revisions.keys().next().value!);
  sessions.set(session, revisions);
}

export function selectedStrategy(req: AgentGenUiRequest, session: HarnessSession) {
  const node = selectedSimulation(req.currentGraph.nodes, req.selectedNodeId);
  const id = node?.genUiApp?.specId;
  const saved = id && sessions.get(session)?.get(id);
  if (!node || !id || !saved || !node.genUiApp?.strategySource || saved.spec.evaluatedSpotMint !== node.genUiApp.evaluatedSpotMint ||
      saved.spec.swapTargetPoolAddress !== node.genUiApp.swapTargetPoolAddress) return;
  const ir = validateStrategyIR(saved.spec.strategySource?.ir).ir;
  if (!ir) return;
  const spec = preservePresentation(structuredClone(saved.spec), node.genUiApp);
  const values = mergePreservedGenUiValues(spec, node.genUiValues);
  if (Object.keys(values).some(k => node.genUiValues?.[k] !== undefined && values[k] !== node.genUiValues[k])) return;
  const evidence = reconstructEvidenceFromSpec(spec);
  return { ir, spec, values, evidence, node, id, at: saved.at, previous: saved.previous };
}
export type ActiveStrategy = NonNullable<ReturnType<typeof selectedStrategy>>;

export type ShockEdit = { value: number; asset?: string };
export type Change =
  | { kind: "ltv" | "reserve" | "range" | "days" | "capital"; value: number; shock?: ShockEdit }
  | { kind: "dex"; venue: "orca" | "raydium" | "meteora"; shock?: ShockEdit }
  | { kind: "shock"; shock: ShockEdit }
  | { kind: "undo" };

export function readChange(t: Intent): Change | null {
  const text = t.text;
  if (/^(?:undo|revert|go back|restore (?:the )?previous|quay lai|khoi phuc|hoan tac)\b/.test(text)) return { kind: "undo" };
  if (t.ambiguousShock) return null;
  const shock: ShockEdit | undefined =
    t.shockPct !== undefined ? { value: t.shockPct, asset: t.shockAsset } : undefined;
  const edit = /\b(?:doi|chuyen|sua|thay|giam|tang|ha|giu nguyen|dat|set|change|lower|reduce|raise|increase|switch|replace|use|keep|cut|adjust|chinh|reset|shock|s[ou]c)\b/.test(text);
  const dex = text.match(/\b(?:orca|raydium|meteora)\b/g)?.at(-1);
  const structuralCount = [t.reserve, t.ltv, t.days, t.band, dex, t.capital].filter(x => x !== undefined).length;
  if (structuralCount > 1) return null;
  if (t.reserve !== undefined && !t.capital && !t.stake && !t.buy && !t.borrow && !t.loss) {
    return { kind: "reserve", value: t.reserve, ...(shock ? { shock } : {}) };
  }
  if (!edit || t.stake || t.buy || t.replay || t.loss !== undefined) return null;
  if (t.ltv !== undefined && !t.capital && !t.band && !t.days && !dex) return { kind: "ltv", value: t.ltv, ...(shock ? { shock } : {}) };
  if (t.band !== undefined && !t.capital && !t.ltv && !dex) return { kind: "range", value: t.band, ...(shock ? { shock } : {}) };
  if (dex && !t.capital && !t.ltv && !t.band && !t.days && !t.noLp && !t.banned.some(x => x === dex)
      && (dex === "orca" || dex === "meteora" || dex === "raydium")) return { kind: "dex", venue: dex, ...(shock ? { shock } : {}) };
  if (t.days && !t.capital && !t.ltv) return { kind: "days", value: t.days, ...(shock ? { shock } : {}) };
  if (t.capital && /\b(?:capital|principal|von)\b/.test(text) && !t.borrow) return { kind: "capital", value: t.capital.amount, ...(shock ? { shock } : {}) };
  if (shock && structuralCount === 0 && !t.borrow && !t.noBorrow && !t.noLp && !t.banned.length) return { kind: "shock", shock };
  return null;
}

/** Fold the *evaluated* N-1 weights, not the unclamped raw sliders, into the next IR. */
function materialize(ctx: ActiveStrategy) {
  const ir = structuredClone(ctx.ir);
  const { values: v, scope, formulaErrors } = evaluateGenUiApp(ctx.spec, ctx.values, buildGenUiMarketContext(ctx.evidence.primaryPool));
  if (formulaErrors.length) return;
  ir.capital.amount = v.capitalQty ?? v.capitalUsd ?? ir.capital.amount;
  ir.horizonDays = v.horizonDays ?? ir.horizonDays;
  for (const l of ir.legs) {
    if ("funding" in l && l.funding.source === "wallet") {
      l.funding.weightPct = scope["effW_" + l.id] ?? l.funding.weightPct;
      if (l.kind === "spot") delete l.weightPct;
    }
    if (l.kind === "stake") l.apyPct = v.stakeApyPct ?? v[l.id + "_apyPct"] ?? l.apyPct;
    if (l.kind === "supply") l.aprPct = v.supplyAprPct ?? v[l.id + "_aprPct"] ?? l.aprPct;
    if (l.kind === "borrow") {
      l.ltvPct = v.ltvPct ?? v[l.id + "_ltvPct"] ?? l.ltvPct;
      l.borrowAprPct = v.borrowAprPct ?? v[l.id + "_borrowAprPct"] ?? l.borrowAprPct;
      l.loopIterations = v.loopCount ?? v[l.id + "_loops"] ?? l.loopIterations;
    }
    if (l.kind === "clmm-lp") {
      const range = v.rangePct ?? v[l.id + "_rangePct"];
      l.lowerPct = range ?? v.lowerRangePct ?? v[l.id + "_loPct"] ?? l.lowerPct;
      l.upperPct = range ?? v.upperRangePct ?? v[l.id + "_hiPct"] ?? l.upperPct;
      const aprKey = v.baseAprPct !== undefined ? "baseAprPct" : l.id + "_aprPct";
      if (v[aprKey] !== ctx.spec.inputs.find(i => i.key === aprKey)?.defaultValue) l.poolAprPct = v[aprKey];
      l.swapRatioToBasePct = v.swapToBasePct ?? v[l.id + "_swapPct"] ?? l.swapRatioToBasePct;
    }
  }
  return ir;
}

function withReserve(ir: StrategyIR, pct: number) {
  if (pct <= 0 || pct >= 100 || !Number.isInteger(pct)) return false;
  const funded = ir.legs.filter(l => "funding" in l && l.funding.source === "wallet");
  const active = funded.filter(l => l.kind !== "reserve");
  const reserves = funded.filter(l => l.kind === "reserve");
  if (!active.length || reserves.length > 1 || reserves[0]?.asset === "USDT") return false;
  const total = 100 - (reserves[0]?.funding.source === "wallet" ? reserves[0].funding.weightPct : 0);
  if (total <= 0) return false;
  for (const leg of active) {
    if (!("funding" in leg) || leg.funding.source !== "wallet") return false;
    const adjusted = leg.funding.weightPct * (100 - pct) / total;
    if (!Number.isInteger(adjusted)) return false;
    leg.funding.weightPct = adjusted;
  }
  const funding = { source: "wallet" as const, weightPct: pct };
  if (reserves[0]) reserves[0].funding = funding;
  else ir.legs.push({ id: "cash_reserve", kind: "reserve", asset: "USDC", funding });
  return true;
}

export function reviseStrategy(ctx: ActiveStrategy, change: Change, t: Intent, session: HarnessSession, locale: "vi" | "en") {
  const unchanged = (vi: string, en: string) => ({ reply: locale === "vi" ? vi : en, node: null });
  const unclear = () => unchanged("Chưa đổi bảng. Hãy chọn đúng chiến lược và nêu một thay đổi trong giới hạn thanh trượt.",
    "No changes. Select the intended simulation and specify one change within its slider limits.");
  const apply = (spec: GenUiAppSpec, values: Record<string, number>, title: string, reply: string) => {
    const result = evaluateGenUiApp(spec, values, buildGenUiMarketContext(ctx.evidence.primaryPool));
    if (result.formulaErrors.length || !spec.mathAudit?.verified) return unclear();
    const node: WhiteboardNodeItem = { ...ctx.node, title, genUiApp: spec, genUiValues: values,
      params: { ...ctx.node.params, capitalUsd: result.scope.capitalUsd, horizonDays: result.scope.horizonDays } };
    return { reply, node };
  };
  if (change.kind === "undo") {
    const prior = ctx.previous && sessions.get(session)?.get(ctx.previous.id);
    if (!prior || !ctx.previous) return unchanged("Không còn phiên bản trước trong phiên này.", "No previous revision remains in this session.");
    const ir = validateStrategyIR(prior.spec.strategySource?.ir).ir;
    if (!ir) return unclear();
    const compiled = compileStrategyIR(ir, reconstructEvidenceFromSpec(prior.spec), { targetLocale: locale });
    const spec = preservePresentation(compiled.spec, prior.spec);
    spec.specId = prior.spec.specId;
    const title = compiled.title;
    return apply(spec, ctx.previous.values, title, locale === "vi" ? "Đã khôi phục phương án và các thanh trượt trước lần sửa gần nhất." : "Restored the previous plan and its slider values.");
  }
  if (change.kind === "days" && ctx.ir.wantsBacktest90d) {
    return unchanged(
      "Bảng lịch sử vẫn giữ nguyên. Để đổi kỳ, hãy yêu cầu một backtest mới với cặp token, số vốn, biên giá và kỳ từ 1 đến 90 ngày.",
      "The current replay is unchanged. To change the period, request a new backtest with the token pair, capital, price range and a period of 1 to 90 days.",
    );
  }
  if (ctx.ir.mode !== "strategy" || ctx.ir.wantsBacktest90d || ctx.ir.maxLossUsd || t.invalid ||
      (t.noBorrow && ctx.ir.leverageAllowed) || t.noLp || t.banned.length) return unclear();
  const ir = materialize(ctx);
  if (!ir) return unclear();
  const shockEdit = change.shock;
  const loans = ir.legs.filter(l => l.kind === "borrow");
  const lps = ir.legs.filter(l => l.kind === "clmm-lp");
  const allowed = new Set<string>();
  let detail = "";
  if (shockEdit) {
    const shockSlider = ctx.spec.inputs.find(i => i.key === "shockPct");
    if (!shockSlider || !ctx.spec.evaluatedSpotSymbol) return unclear();
    if (shockEdit.asset && !sameOnChainAsset(shockEdit.asset, ctx.spec.evaluatedSpotSymbol)) return unclear();
    if (!Number.isInteger(shockEdit.value) || shockEdit.value < -90 || shockEdit.value > 300) return unclear();
    if (shockEdit.value < ir.shockRange.minPct || shockEdit.value > ir.shockRange.maxPct) {
      ir.shockRange = {
        minPct: Math.min(ir.shockRange.minPct, Math.min(shockEdit.value, -10)),
        maxPct: Math.max(ir.shockRange.maxPct, Math.max(shockEdit.value, 10)),
      };
    }
    allowed.add("shockPct");
  }
  if (change.kind === "ltv") {
    if (loans.length !== 1 || change.value <= 0) return unclear();
    detail = "LTV " + loans[0].ltvPct + "% → " + change.value + "%";
    loans[0].ltvPct = change.value;
    allowed.add("ltvPct");
  } else if (change.kind === "dex") {
    const from = t.text.match(/\b(?:orca|raydium|meteora)\b/g) ?? [];
    if (lps.length !== 1 || from.length > 2 || (from.length === 2 && from[0] !== lps[0].dex)) return unclear();
    const venueChanged = lps[0].dex !== change.venue;
    lps[0].dex = change.venue;
    const name = { orca: "Orca", raydium: "Raydium", meteora: "Meteora" }[change.venue];
    // Only the automatic fee estimate follows the venue. materialize()
    // pins any edited APR on the leg, just like an explicit assumption.
    if (venueChanged && lps[0].poolAprPct === undefined) allowed.add("baseAprPct");
    detail = "LP → " + name;
  } else if (change.kind === "reserve") {
    if ((t.reserveAsset && t.reserveAsset !== "USDC") || /\busdt\b/.test(t.text) || !withReserve(ir, change.value)) return unclear();
    detail = (locale === "vi" ? "Dự phòng " : "Reserve ") + change.value + "% USDC";
    for (const l of ir.legs) allowed.add("w_" + l.id);
  } else if (change.kind === "range") {
    if (lps.length !== 1 || lps[0].lowerPct !== lps[0].upperPct) return unclear();
    lps[0].lowerPct = lps[0].upperPct = change.value;
    detail = "LP ±" + change.value + "%";
    allowed.add("rangePct");
  } else if (change.kind === "days") {
    ir.horizonDays = change.value;
    allowed.add("horizonDays");
    detail = change.value + (locale === "vi" ? " ngày" : " days");
  } else if (change.kind === "capital") {
    if (t.capital?.symbol !== ir.capital.symbol) return unclear();
    ir.capital.amount = change.value;
    allowed.add(ctx.values.capitalQty ? "capitalQty" : "capitalUsd");
    detail = change.value + " " + ir.capital.symbol;
  }
  const valid = validateStrategyIR(ir).ir;
  if (!valid) return unclear();
  const compiled = compileStrategyIR(valid, ctx.evidence, { targetLocale: locale });
  const spec = preservePresentation(compiled.spec, ctx.spec);
  const values = mergePreservedGenUiValues(spec);
  if (shockEdit) {
    const nextShockSlider = spec.inputs.find(i => i.key === "shockPct");
    if (!nextShockSlider || shockEdit.value < nextShockSlider.min || shockEdit.value > nextShockSlider.max) return unclear();
    values.shockPct = shockEdit.value;
  }
  if (change.kind === "dex") {
    const matched = spec.executionSteps?.some(step => step.action === "lp" && step.protocol === change.venue && step.poolAddress);
    const pinned = lps[0].poolAprPct !== undefined;
    const rate = values.baseAprPct;
    if (rate !== undefined) {
      detail += pinned
        ? (locale === "vi" ? " · Giữ APR giả định " : " · Kept assumed APR ") + rate + "%"
        : (locale === "vi" ? " · APR mô hình " : " · Model APR ") + rate + "%";
    }
    if (!matched) detail += locale === "vi" ? " · chưa xác nhận pool đích" : " · target pool not confirmed";
  }
  for (const [k, value] of Object.entries(ctx.values)) {
    if (allowed.has(k)) continue;
    if (k === "shockPct") values[k] = value;
    if (values[k] !== value) return unclear();
  }
  if ("value" in change && change.kind !== "reserve") {
    const nonShockAllowed = [...allowed].filter(k => k !== "shockPct");
    if (!nonShockAllowed.some(k => values[k] === change.value)) return unclear();
  }
  if (shockEdit && values.shockPct !== shockEdit.value) return unclear();
  if (shockEdit) {
    const shockEval = evaluateGenUiApp(spec, values, buildGenUiMarketContext(ctx.evidence.primaryPool));
    if (shockEval.formulaErrors.length) return unclear();
    const sym = spec.evaluatedSpotSymbol ?? ctx.spec.evaluatedSpotSymbol ?? "SOL";
    const signPct = (shockEdit.value > 0 ? "+" : "") + shockEdit.value + "%";
    const { netEquityUsd, netPnlUsd } = shockEval.scope;
    const hfs = loans.map(l => shockEval.scope[l.id + "_hf"]).filter(Number.isFinite);
    const metrics = Number.isFinite(netEquityUsd) && Number.isFinite(netPnlUsd)
      ? " (" + (locale === "vi" ? "Vốn ròng " : "Equity ") + formatGenUiValue(netEquityUsd, "usd") +
        " · PnL " + formatGenUiValue(netPnlUsd, "usd_signed") +
        (hfs.length ? " · HF " + Math.min(...hfs).toFixed(2) : "") + ")"
      : "";
    const shockDetail = sym + " " + signPct + metrics;
    detail = detail ? detail + " · " + shockDetail : shockDetail;
  }
  const result = apply(spec, values, compiled.title, detail + ". " + compiled.replySummary);
  if (result.node) rememberStrategy(session, spec, { id: ctx.id, values: ctx.values }, ctx.at);
  return result;
}
