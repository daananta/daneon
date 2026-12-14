import { retainedFraction, shareFraction } from "./allocation";
import type {
  GenUiComputedVar,
  GenUiExecutionEdgeSpec,
  GenUiExecutionStepSpec,
  GenUiWidgetSpec,
} from "@/lib/genui-engine";
import type { StrategyLeg } from "./schema";

function isIdentStart(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95;
}

function isIdentPart(code: number): boolean {
  return isIdentStart(code) || (code >= 48 && code <= 57);
}

function hasIdent(text: string | undefined, target: string): boolean {
  if (!text) return false;
  let i = 0;
  while (i < text.length) {
    if (isIdentStart(text.charCodeAt(i))) {
      let j = i + 1;
      while (j < text.length && isIdentPart(text.charCodeAt(j))) j += 1;
      if (text.slice(i, j) === target) return true;
      i = j;
    } else {
      i += 1;
    }
  }
  return false;
}

function replaceIdent(text: string, target: string, replacement: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    if (isIdentStart(text.charCodeAt(i))) {
      let j = i + 1;
      while (j < text.length && isIdentPart(text.charCodeAt(j))) j += 1;
      const tok = text.slice(i, j);
      out += tok === target ? replacement : tok;
      i = j;
    } else {
      out += text[i];
      i += 1;
    }
  }
  return out;
}

function addTemplateKeys(text: string | undefined, out: Set<string>): void {
  if (!text) return;
  let idx = 0;
  while (idx < text.length) {
    const start = text.indexOf("{{", idx);
    if (start < 0) break;
    const end = text.indexOf("}}", start + 2);
    if (end < 0) break;
    const key = text.slice(start + 2, end).trim();
    if (key) out.add(key);
    idx = end + 2;
  }
}

/**
 * Pre-computes budgets (`bud_*`) and retained budgets (`ret_*`) for all wallet-rooted
 * non-borrow leg chains BEFORE borrow legs compile so repay triggers always resolve
 * exact retained budgets without forward-reference errors (0 Regex).
 */
export function precomputeWalletDerivedBudgets(params: {
  sortedLegs: StrategyLeg[];
  downstreamShareByLegId: ReadonlyMap<string, number>;
  legBudgetVarById: Map<string, string>;
  legRetainedBudgetVarById: Map<string, string>;
  globalComputed: GenUiComputedVar[];
}): void {
  const { sortedLegs, downstreamShareByLegId, legBudgetVarById, legRetainedBudgetVarById, globalComputed } = params;
  let progress = true;
  while (progress) {
    progress = false;
    for (const leg of sortedLegs) {
      if (leg.kind === "borrow" || leg.kind === "conditional-trigger") continue;
      if (!legBudgetVarById.has(leg.id) && leg.funding.source === "leg") {
        const parentBud = legBudgetVarById.get(leg.funding.legId);
        if (parentBud) {
          const shareFrac = shareFraction(leg.funding.sharePct);
          const budKey = `bud_${leg.id}`;
          globalComputed.push({ key: budKey, formula: `${parentBud} * ${shareFrac}` });
          legBudgetVarById.set(leg.id, budKey);
          progress = true;
        }
      }
    }
  }
  for (const leg of sortedLegs) {
    if (leg.kind === "borrow" || leg.kind === "conditional-trigger") continue;
    const grossBudget = legBudgetVarById.get(leg.id);
    if (!grossBudget || legRetainedBudgetVarById.has(leg.id)) continue;
    const dsShare = downstreamShareByLegId.get(leg.id) ?? 0;
    if (dsShare > 0) {
      const retFrac = retainedFraction(dsShare);
      const retKey = `ret_${leg.id}`;
      globalComputed.push({ key: retKey, formula: retFrac === "0" ? "0" : `${grossBudget} * ${retFrac}` });
      legRetainedBudgetVarById.set(leg.id, retKey);
    } else {
      legRetainedBudgetVarById.set(leg.id, grossBudget);
    }
  }
}

interface FormulaSlot {
  get: () => string | undefined;
  set: (v: string) => void;
  maxLen: number;
}

function collectSpecFormulaSlots(params: {
  widgets: GenUiWidgetSpec[];
  executionSteps: GenUiExecutionStepSpec[];
  executionEdges: GenUiExecutionEdgeSpec[];
}): { slots: FormulaSlot[]; hardPinned: Set<string> } {
  const slots: FormulaSlot[] = [];
  const hardPinned = new Set<string>();
  const addSlot = (obj: Record<string, unknown>, key: string, maxLen: number) => {
    if (typeof obj[key] === "string" && (obj[key] as string).length > 0) {
      slots.push({
        get: () => obj[key] as string | undefined,
        set: (v: string) => { obj[key] = v; },
        maxLen,
      });
    }
  };
  const pinVar = (v?: string) => { if (v) hardPinned.add(v); };

  for (const w of params.widgets) {
    if (w.type === "kpi-grid") {
      addTemplateKeys(w.title, hardPinned);
      for (const it of w.items) {
        addTemplateKeys(it.label, hardPinned);
        addTemplateKeys(it.subtitle, hardPinned);
        addSlot(it as Record<string, unknown>, "formula", 440);
        addSlot(it as Record<string, unknown>, "toneFormula", 260);
      }
    } else if (w.type === "alert") {
      addTemplateKeys(w.title, hardPinned);
      addTemplateKeys(w.message, hardPinned);
      addSlot(w as Record<string, unknown>, "conditionFormula", 440);
      addSlot(w as Record<string, unknown>, "metricFormula", 260);
    } else if (w.type === "gauge") {
      addTemplateKeys(w.label, hardPinned);
      addTemplateKeys(w.caption, hardPinned);
      addSlot(w as Record<string, unknown>, "valueFormula", 440);
    } else if (w.type === "chart") {
      addTemplateKeys(w.title, hardPinned);
      pinVar(w.xVar);
      addSlot(w as Record<string, unknown>, "referenceXFormula", 260);
      addSlot(w as Record<string, unknown>, "secondaryReferenceXFormula", 260);
      for (const s of w.series) addSlot(s as Record<string, unknown>, "formula", 440);
    } else if (w.type === "scenario-table") {
      addTemplateKeys(w.title, hardPinned);
      pinVar(w.rowVar);
      for (const c of w.columns) addSlot(c as Record<string, unknown>, "formula", 440);
    } else if (w.type === "breakdown") {
      addTemplateKeys(w.title, hardPinned);
      for (const it of w.items) addSlot(it as Record<string, unknown>, "formula", 440);
    } else if (w.type === "historical-backtest") {
      pinVar(w.capitalVar);
      pinVar(w.rangeVar);
      pinVar(w.lowerRangeVar);
      pinVar(w.upperRangeVar);
      pinVar(w.baseAprVar);
      pinVar(w.hedgeWeightVar);
      pinVar(w.lpWeightVar);
      pinVar(w.goldShareVar);
    }
  }
  for (const s of params.executionSteps) {
    addTemplateKeys(s.title, hardPinned);
    addTemplateKeys(s.subtitle, hardPinned);
    addSlot(s as Record<string, unknown>, "amountFormula", 440);
    addSlot(s as Record<string, unknown>, "collateralAmountFormula", 440);
    addSlot(s as Record<string, unknown>, "tokenAmountFormula", 440);
    addSlot(s as Record<string, unknown>, "rangeLowFormula", 260);
    addSlot(s as Record<string, unknown>, "rangeHighFormula", 260);
    addSlot(s as Record<string, unknown>, "conditionFormula", 260);
  }
  for (const e of params.executionEdges) {
    addTemplateKeys(e.label, hardPinned);
    addTemplateKeys(e.conditionLabel, hardPinned);
    addSlot(e as Record<string, unknown>, "amountFormula", 440);
    addSlot(e as Record<string, unknown>, "sharePctFormula", 260);
  }
  return { slots, hardPinned };
}

/**
 * Phase 3 compactor: when a 9-12 leg strategy still exceeds `limit` computed vars
 * after dead-code elimination & helper inlining, safely inlines non-mandatory,
 * non-template-referenced computed vars across computed vars, widgets, steps, and edges
 * while strictly honoring every field's schema character cap (0 Regex).
 */
export function inlineComputedAcrossSpec(params: {
  list: GenUiComputedVar[];
  widgets: GenUiWidgetSpec[];
  executionSteps: GenUiExecutionStepSpec[];
  executionEdges: GenUiExecutionEdgeSpec[];
  mandatoryKeys: string[];
  limit: number;
}): GenUiComputedVar[] {
  const { list, widgets, executionSteps, executionEdges, mandatoryKeys, limit } = params;
  if (list.length <= limit) return list;

  const { slots, hardPinned } = collectSpecFormulaSlots({ widgets, executionSteps, executionEdges });
  for (const k of mandatoryKeys) hardPinned.add(k);

  while (list.length > limit) {
    let bestIdx = -1;
    let bestScore = Infinity;

    for (let i = 0; i < list.length; i += 1) {
      const cand = list[i];
      if (hardPinned.has(cand.key)) continue;
      const wrapped = `(${cand.formula})`;
      let uses = 0;
      let fits = true;

      for (let j = i + 1; j < list.length; j += 1) {
        if (!hasIdent(list[j].formula, cand.key)) continue;
        uses += 1;
        if (replaceIdent(list[j].formula, cand.key, wrapped).length > 440) {
          fits = false;
          break;
        }
      }
      if (!fits) continue;

      for (const slot of slots) {
        const cur = slot.get();
        if (!hasIdent(cur, cand.key)) continue;
        uses += 1;
        if (replaceIdent(cur!, cand.key, wrapped).length > slot.maxLen) {
          fits = false;
          break;
        }
      }
      if (!fits) continue;

      const score = uses * cand.formula.length;
      if (score < bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }

    if (bestIdx < 0) break;
    const chosen = list[bestIdx];
    const wrapped = `(${chosen.formula})`;
    for (let j = bestIdx + 1; j < list.length; j += 1) {
      if (hasIdent(list[j].formula, chosen.key)) {
        list[j] = { ...list[j], formula: replaceIdent(list[j].formula, chosen.key, wrapped) };
      }
    }
    for (const slot of slots) {
      const cur = slot.get();
      if (cur && hasIdent(cur, chosen.key)) {
        slot.set(replaceIdent(cur, chosen.key, wrapped));
      }
    }
    list.splice(bestIdx, 1);
  }

  return list;
}
