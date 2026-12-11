import type {
  GenUiAppSpec,
  GenUiComputedVar,
  GenUiExecutionEdgeSpec,
  GenUiExecutionStepSpec,
  GenUiWidgetSpec,
} from "@/lib/genui-engine";
import { WALLET_ROOT_NODE_ID } from "@/lib/execution-graph";
import { inlineComputedAcrossSpec } from "./computed-inline";

const MAX_INLINED_FORMULA_LEN = 440;

function isIdentStart(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95;
}

function isIdentPart(code: number): boolean {
  return isIdentStart(code) || (code >= 48 && code <= 57);
}

/**
 * Pure character-scanner extracting all identifier tokens from a formula or {{template}} (0 Regex).
 */
export function extractIdentifiers(text: string | undefined): Set<string> {
  const out = new Set<string>();
  if (!text) return out;
  let i = 0;
  while (i < text.length) {
    const code = text.charCodeAt(i);
    if (isIdentStart(code)) {
      let j = i + 1;
      while (j < text.length && isIdentPart(text.charCodeAt(j))) j += 1;
      out.add(text.slice(i, j));
      i = j;
    } else {
      i += 1;
    }
  }
  return out;
}

function replaceIdentifierExact(formula: string, target: string, replacement: string): string {
  let out = "";
  let i = 0;
  while (i < formula.length) {
    const code = formula.charCodeAt(i);
    if (isIdentStart(code)) {
      let j = i + 1;
      while (j < formula.length && isIdentPart(formula.charCodeAt(j))) j += 1;
      const tok = formula.slice(i, j);
      out += tok === target ? replacement : tok;
      i = j;
    } else {
      out += formula[i];
      i += 1;
    }
  }
  return out;
}

function collectPinnedIdentifiers(params: {
  widgets: GenUiWidgetSpec[];
  executionSteps: GenUiExecutionStepSpec[];
  executionEdges: GenUiExecutionEdgeSpec[];
  extraPinnedKeys: string[];
}): Set<string> {
  const pinned = new Set<string>(params.extraPinnedKeys);
  const addText = (s?: string) => {
    for (const id of extractIdentifiers(s)) pinned.add(id);
  };

  for (const w of params.widgets) {
    if (w.type === "kpi-grid") {
      addText(w.title);
      for (const it of w.items) {
        addText(it.label);
        addText(it.formula);
        addText(it.toneFormula);
        addText(it.subtitle);
      }
    } else if (w.type === "alert") {
      addText(w.title);
      addText(w.message);
      addText(w.conditionFormula);
      addText(w.metricFormula);
    } else if (w.type === "gauge") {
      addText(w.label);
      addText(w.valueFormula);
      addText(w.caption);
    } else if (w.type === "chart") {
      addText(w.title);
      addText(w.referenceXFormula);
      addText(w.secondaryReferenceXFormula);
      for (const s of w.series) addText(s.formula);
    } else if (w.type === "scenario-table") {
      addText(w.title);
      for (const c of w.columns) addText(c.formula);
    } else if (w.type === "breakdown") {
      addText(w.title);
      for (const it of w.items) addText(it.formula);
    } else if (w.type === "historical-backtest") {
      addText(w.capitalVar);
      addText(w.rangeVar);
      addText(w.lowerRangeVar);
      addText(w.upperRangeVar);
      addText(w.baseAprVar);
    }
  }

  for (const s of params.executionSteps) {
    addText(s.title);
    addText(s.subtitle);
    addText(s.amountFormula);
    addText(s.collateralAmountFormula);
    addText(s.tokenAmountFormula);
    addText(s.rangeLowFormula);
    addText(s.rangeHighFormula);
    addText(s.conditionFormula);
  }

  for (const e of params.executionEdges) {
    addText(e.label);
    addText(e.conditionLabel);
    addText(e.amountFormula);
    addText(e.sharePctFormula);
  }

  return pinned;
}

/**
 * Dependency-preserving computed-variable compactor (0 Regex).
 * Guarantees `result.length <= limit` without EVER dropping portfolio summary vars,
 * IL physics vars, or any formula variable referenced by widgets/steps/edges.
 */
export function compactComputedVarsToLimit(params: {
  computed: GenUiComputedVar[];
  widgets: GenUiWidgetSpec[];
  executionSteps: GenUiExecutionStepSpec[];
  executionEdges: GenUiExecutionEdgeSpec[];
  mandatoryKeys: string[];
  limit?: number;
}): GenUiComputedVar[] {
  const limit = params.limit ?? 60;
  if (params.computed.length <= limit) return params.computed;

  const pinned = collectPinnedIdentifiers({
    widgets: params.widgets,
    executionSteps: params.executionSteps,
    executionEdges: params.executionEdges,
    extraPinnedKeys: params.mandatoryKeys,
  });

  let list = params.computed.map((c) => ({ ...c }));

  // Phase 1: Dead-variable elimination (fixed point)
  let changed = true;
  while (changed && list.length > limit) {
    changed = false;
    const refCounts = new Map<string, number>();
    for (const c of list) {
      for (const id of extractIdentifiers(c.formula)) {
        refCounts.set(id, (refCounts.get(id) ?? 0) + 1);
      }
    }
    const next = list.filter((c) => pinned.has(c.key) || (refCounts.get(c.key) ?? 0) > 0);
    if (next.length < list.length) {
      list = next;
      changed = true;
    }
  }

  // Phase 2: Safe inlining of short non-pinned intermediate helpers while keeping formula length <= 440
  while (list.length > limit) {
    let bestIdx = -1;
    let bestScore = Infinity;

    for (let i = 0; i < list.length; i += 1) {
      const cand = list[i];
      if (pinned.has(cand.key)) continue;
      const wrapped = `(${cand.formula})`;
      let uses = 0;
      let fits = true;
      for (let j = i + 1; j < list.length; j += 1) {
        const ids = extractIdentifiers(list[j].formula);
        if (!ids.has(cand.key)) continue;
        uses += 1;
        const expanded = replaceIdentifierExact(list[j].formula, cand.key, wrapped);
        if (expanded.length > MAX_INLINED_FORMULA_LEN) {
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
      list[j] = {
        ...list[j],
        formula: replaceIdentifierExact(list[j].formula, chosen.key, wrapped),
      };
    }
    list.splice(bestIdx, 1);
  }

  return list.length > limit
    ? inlineComputedAcrossSpec({ list, widgets: params.widgets, executionSteps: params.executionSteps, executionEdges: params.executionEdges, mandatoryKeys: params.mandatoryKeys, limit })
    : list;
}

/**
 * Filters execution steps (capped at `maxSteps`) and prunes any dangling `dependsOnStepIds`
 * or `executionEdges` referencing dropped steps.
 */
export function finalizeExecutionStepsAndEdges(
  rawSteps: GenUiExecutionStepSpec[],
  rawEdges: GenUiExecutionEdgeSpec[],
  maxSteps = 16,
  maxEdges = 32,
): {
  executionSteps: GenUiExecutionStepSpec[];
  executionEdges: GenUiExecutionEdgeSpec[];
} {
  const keptSteps = rawSteps.slice(0, maxSteps);
  const keptIds = new Set(keptSteps.map((s) => s.id));

  const executionSteps = keptSteps.map((s) => {
    const cleanDeps = (s.dependsOnStepIds ?? []).filter((id) => keptIds.has(id));
    const cleanDep = s.dependsOnStepId && keptIds.has(s.dependsOnStepId)
      ? s.dependsOnStepId
      : cleanDeps[0];
    const next: GenUiExecutionStepSpec = { ...s };
    if (cleanDep) next.dependsOnStepId = cleanDep;
    else delete next.dependsOnStepId;
    if (cleanDeps.length > 0) next.dependsOnStepIds = cleanDeps;
    else delete next.dependsOnStepIds;
    return next;
  });

  const seenEdgeIds = new Set<string>();
  const clampEdgeId = (rawId: string | undefined, idx: number): string => {
    const base = (rawId?.trim() || `edge_${idx + 1}`).slice(0, 60);
    if (!seenEdgeIds.has(base)) {
      seenEdgeIds.add(base);
      return base;
    }
    let n = 2;
    while (seenEdgeIds.has(`${base.slice(0, 56)}_${n}`)) n += 1;
    const unique = `${base.slice(0, 56)}_${n}`;
    seenEdgeIds.add(unique);
    return unique;
  };

  const executionEdges = rawEdges
    .filter(
      (e) =>
        (e.from === WALLET_ROOT_NODE_ID || keptIds.has(e.from)) &&
        keptIds.has(e.to),
    )
    .slice(0, maxEdges)
    .map((e, idx) => ({ ...e, id: clampEdgeId(e.id, idx) }));

  return { executionSteps, executionEdges };
}

/**
 * Strips heavy read-only `candles` arrays and `mathAudit` before sending a GenUiAppSpec
 * to the Inspect-to-Edit LLM, then re-hydrates them and immutable anchor metadata cleanly.
 */
export function stripSpecForLlmPatch(spec: GenUiAppSpec): GenUiAppSpec {
  const stripped: GenUiAppSpec = {
    ...spec,
    widgets: spec.widgets.map((w) =>
      w.type === "historical-backtest" ? { ...w, candles: [] } : w,
    ),
  };
  delete stripped.mathAudit;
  delete stripped.strategySource;
  return stripped;
}

export function downsampleCandlesToMax<T>(candles: T[], max = 120): T[] {
  if (candles.length <= max) return candles;
  const out: T[] = [];
  const step = (candles.length - 1) / (max - 1);
  for (let i = 0; i < max; i += 1) {
    out.push(candles[Math.round(i * step)]);
  }
  return out;
}

export function rehydratePatchedSpec(
  patched: GenUiAppSpec,
  original: GenUiAppSpec,
): GenUiAppSpec {
  const origBacktests = original.widgets.filter(
    (w): w is Extract<GenUiWidgetSpec, { type: "historical-backtest" }> =>
      w.type === "historical-backtest",
  );
  let btIdx = 0;
  const widgets = patched.widgets.map((w) => {
    if (w.type !== "historical-backtest") return w;
    const src =
      origBacktests.find((ob) => ob.symbol === w.symbol && ob.strategy === w.strategy) ??
      origBacktests[btIdx];
    btIdx += 1;
    if (!src) return { ...w, candles: downsampleCandlesToMax(w.candles, 120) };
    return {
      ...w,
      candles: downsampleCandlesToMax(w.candles.length >= 2 ? w.candles : src.candles, 120),
      source: src.source,
      isSyntheticFallback: src.isSyntheticFallback,
    };
  });

  const keptStepIds = new Set((patched.executionSteps ?? []).map((s) => s.id));
  const rawEdges = patched.executionEdges?.length ? patched.executionEdges : (original.executionEdges ?? []);
  const executionEdges = rawEdges.filter((e) => (e.from === WALLET_ROOT_NODE_ID || keptStepIds.has(e.from)) && keptStepIds.has(e.to));
  const origTierByKey = new Map(original.inputs.map((i) => [i.key, i.tier]));
  const inputs = patched.inputs.map((inp) => {
    const tier = inp.tier ?? origTierByKey.get(inp.key);
    return tier ? { ...inp, tier } : inp;
  });

  return {
    ...patched,
    specId: patched.specId ?? original.specId,
    swapTargetSymbol: patched.swapTargetSymbol ?? original.swapTargetSymbol,
    swapTargetPoolAddress: patched.swapTargetPoolAddress ?? original.swapTargetPoolAddress,
    evaluatedSpotPriceUsd: patched.evaluatedSpotPriceUsd ?? original.evaluatedSpotPriceUsd,
    evaluatedSpotSymbol: patched.evaluatedSpotSymbol ?? original.evaluatedSpotSymbol,
    evaluatedSpotMint: patched.evaluatedSpotMint ?? original.evaluatedSpotMint,
    inputs,
    widgets,
    ...(executionEdges.length > 0 ? { executionEdges } : {}),
  };
}
