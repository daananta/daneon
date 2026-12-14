import { executionBinding, projectionReason } from "./execution-availability";
import { replayBindingIssue, type GenUiAppSpec } from "@/lib/genui-engine";
import type { GatheredEvidence, MultiPoolScanEvidence } from "@/lib/genui/types";
import type { SolanaPool } from "@/lib/types";
import { compileStrategyIR } from "./compiler";
import { MissingMarketEvidence } from "./formula-helpers";
import { extractRequiredAssets } from "./assets";
import { validateStrategyIR } from "./validator";
import { buildDefaultTitle } from "./widget-builder";

function isSolanaPoolLike(val: unknown): val is SolanaPool {
  if (!val || typeof val !== "object") return false;
  const rec = val as Record<string, unknown>;
  return (
    typeof rec.address === "string" &&
    typeof rec.baseSymbol === "string" &&
    typeof rec.priceUsd === "number" &&
    Number.isFinite(rec.priceUsd)
  );
}

export function reconstructEvidenceFromSpec(spec: GenUiAppSpec): GatheredEvidence {
  const market = spec.strategySource?.market;
  const rawPools = Array.isArray(market?.pools)
    ? market.pools.filter(isSolanaPoolLike)
    : [];
  const primaryPool = isSolanaPoolLike(market?.primaryPool)
    ? market.primaryPool
    : rawPools[0] ?? null;

  const poolsByMint: Record<string, SolanaPool> = {};
  if (primaryPool?.baseMint) poolsByMint[primaryPool.baseMint] = primaryPool;
  for (const p of rawPools) {
    if (p.baseMint && !poolsByMint[p.baseMint]) poolsByMint[p.baseMint] = p;
  }

  const issue = replayBindingIssue(spec);
  const btWidget = spec.widgets.find(
    (w): w is Extract<(typeof spec.widgets)[number], { type: "historical-backtest" }> =>
      w.type === "historical-backtest",
  );

  const source = issue ?? (btWidget?.isSyntheticFallback ? "synthetic-source" : btWidget?.source ?? market?.ohlcvSource);
  return {
    pools: rawPools,
    primaryPool,
    poolsByMint,
    risk: (market?.risk as GatheredEvidence["risk"]) ?? null,
    jupiter: (market?.jupiter as GatheredEvidence["jupiter"]) ?? null,
    volatility: null,
    ...(btWidget?.market ? { ohlcvMarket: btWidget.market } : {}),
    ...(btWidget?.candles ? { ohlcvCandles: issue ? [] : btWidget.candles } : {}),
    ...(source ? { ohlcvSource: source } : {}),
    ...(market?.multiPoolScan
      ? { multiPoolScan: market.multiPoolScan as MultiPoolScanEvidence }
      : {}),
  };
}

/** Reapply only explicit display preferences, never copy formulas or steps. */
export function preservePresentation(spec: GenUiAppSpec, previous: GenUiAppSpec) {
  if (!spec.strategySource || !previous.strategySource) return spec;
  const { inputLabels, scenarioRows, widgetTitles, chartRange } = previous.strategySource;
  if (inputLabels) {
    spec.strategySource.inputLabels = inputLabels;
    for (const input of spec.inputs) {
      if (Object.hasOwn(inputLabels, input.key)) input.label = inputLabels[input.key];
    }
  }
  if (scenarioRows) spec.strategySource.scenarioRows = scenarioRows;
  if (widgetTitles) spec.strategySource.widgetTitles = widgetTitles;
  if (chartRange) spec.strategySource.chartRange = chartRange;
  for (const [idx, w] of spec.widgets.entries()) {
    if (w.type === "scenario-table" && scenarioRows && Object.hasOwn(scenarioRows, w.rowVar)) {
      w.rowValues = scenarioRows[w.rowVar];
    }
    const key = String(idx);
    if (widgetTitles && Object.hasOwn(widgetTitles, key) && "title" in w) {
      w.title = widgetTitles[key];
    }
    if (w.type === "chart" && chartRange && Object.hasOwn(chartRange, key)) {
      w.xMin = chartRange[key].xMin;
      w.xMax = chartRange[key].xMax;
      delete w.xMinFormula;
      delete w.xMaxFormula;
    }
  }
  return spec;
}

/**
 * Resolves a pure-locale title in 0ms directly from `spec.strategySource` when available.
 */
export function resolveStrategyTitleForLocale(
  spec: GenUiAppSpec | undefined,
  targetLocale: "vi" | "en",
): string | null {
  if (!spec?.strategySource) return null;
  const parsed = validateStrategyIR(spec.strategySource.ir);
  if (!parsed.ok || !parsed.ir) return null;
  return buildDefaultTitle(parsed.ir, spec.evaluatedSpotSymbol ?? extractRequiredAssets(parsed.ir).primaryAsset, targetLocale).title;
}

/**
 * Single Source of Truth 0ms locale re-compiler.
 * Compiles directly from validated `StrategyIR` + cached market snapshot into `targetLocale`,
 * preserving `specId` and all input keys so user slider values remain 100% intact.
 */
export function recompileGenUiSpecForLocale(
  spec: GenUiAppSpec,
  targetLocale: "vi" | "en",
): { spec: GenUiAppSpec; title?: string; recompiled: boolean } {
  const source = spec.strategySource;
  if (source?.planVersion !== 2 || !Array.isArray(source.market?.pools) || replayBindingIssue(spec)) {
    return { spec, recompiled: false };
  }
  // Translate at the latest observation in the saved plan. Execution still checks real time.
  const { market } = source;
  const timestamps: number[] = [];
  const collect = (at: unknown) => {
    if (typeof at === "number" && Number.isFinite(at) && at > 0) timestamps.push(at);
  };
  for (const raw of [market.primaryPool, ...market.pools]) {
    const pool = raw as Partial<SolanaPool> | null;
    collect(pool?.observation?.observedAt);
    collect(pool?.clmmObservation?.observedAt);
  }
  collect((market.jupiter as GatheredEvidence["jupiter"])?.quote?.observedAt);
  if ("jupiterByMint" in market && market.jupiterByMint && typeof market.jupiterByMint === "object") {
    for (const bundle of Object.values(market.jupiterByMint)) collect(bundle?.quote?.observedAt);
  }
  const wallNow = Date.now();
  const maxObs = timestamps.length ? Math.max(...timestamps) : 0;
  const snapshotNow = maxObs > 0 && maxObs <= wallNow ? maxObs : wallNow;
  const blocked = projectionReason(spec, snapshotNow);
  if (maxObs > wallNow || (blocked && blocked !== spec.projectionOnly)) return { spec, recompiled: false };

  const validated = validateStrategyIR(source.ir);
  if (!validated.ok || !validated.ir) return { spec, recompiled: false };

  const evidence = reconstructEvidenceFromSpec(spec);
  if (source.compiledLocale === targetLocale) {
    const title = resolveStrategyTitleForLocale(spec, targetLocale);
    return {
      spec,
      title: title ?? undefined,
      recompiled: true,
    };
  }

  let compiled;
  try {
    compiled = compileStrategyIR(validated.ir, evidence, { targetLocale, now: snapshotNow });
  } catch (error) {
    // Legacy snapshots without source data can still translate their static labels.
    if (error instanceof MissingMarketEvidence) return { spec, recompiled: false };
    throw error;
  }
  if (compiled.spec.projectionOnly !== spec.projectionOnly || compiled.primary.mint !== spec.evaluatedSpotMint ||
      compiled.spec.swapTargetPoolAddress !== spec.swapTargetPoolAddress ||
      compiled.spec.inputs.some(i => i.defaultValue !== spec.inputs.find(original => original.key === i.key)?.defaultValue)) {
    return { spec, recompiled: false };
  }
  // Keep even older snapshots' original pool order and observation timestamps in the binding.
  if (compiled.spec.strategySource) {
    compiled.spec.strategySource.market = market;
    compiled.spec.strategySource.executionBinding = executionBinding(compiled.spec);
  }
  return {
    spec: {
      ...preservePresentation(compiled.spec, spec),
      ...(spec.specId ? { specId: spec.specId } : {}),
    },
    title: compiled.title,
    recompiled: true,
  };
}
