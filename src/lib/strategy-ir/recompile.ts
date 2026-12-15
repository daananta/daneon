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

function isSamePoolIdentity(a: SolanaPool, b: SolanaPool): boolean {
  return (
    a.address === b.address &&
    a.baseMint === b.baseMint &&
    a.quoteMint === b.quoteMint &&
    a.dexId === b.dexId &&
    a.baseSymbol === b.baseSymbol &&
    a.quoteSymbol === b.quoteSymbol
  );
}

function rebindMultiPoolScan(
  rawScan: unknown,
  knownPools: SolanaPool[],
): MultiPoolScanEvidence | undefined {
  if (!rawScan || typeof rawScan !== "object") return undefined;
  const scan = rawScan as MultiPoolScanEvidence;
  const rebindCandidate = <T extends { pool: SolanaPool } | null | undefined>(cand: T): T => {
    if (!cand || typeof cand !== "object" || !isSolanaPoolLike(cand.pool)) return null as T;
    const matched = knownPools.find((p) => isSamePoolIdentity(p, cand.pool));
    if (!matched) return null as T;
    return { ...cand, pool: matched };
  };
  const primaryCrypto = rebindCandidate(scan.primaryCrypto);
  if (!primaryCrypto) return undefined;
  return {
    ...scan,
    primaryCrypto,
    secondaryCrypto: rebindCandidate(scan.secondaryCrypto),
    goldRwa: rebindCandidate(scan.goldRwa),
    equityRwa: rebindCandidate(scan.equityRwa),
  };
}

function semanticStepSignature(spec: GenUiAppSpec): string {
  const inputs = Array.isArray(spec.inputs)
    ? spec.inputs.map((i) => [i.key, i.kind, i.min, i.max, i.step, i.defaultValue])
    : [];
  const computed = Array.isArray(spec.computed)
    ? spec.computed.map((c) => [c.key, c.formula])
    : [];
  const steps = Array.isArray(spec.executionSteps)
    ? spec.executionSteps.map((s) => [
        s.id, s.action, s.protocol, s.inputMint, s.secondaryInputMint, s.outputMint,
        s.poolAddress, s.amountFormula, s.tokenAmountFormula, s.collateralAmountFormula,
        s.dependsOnStepId, s.dependsOnStepIds, s.fundingSource, s.conditionFormula,
        s.feedsLpStepId, s.repayTargetStepId, s.inputSymbol, s.secondaryInputSymbol,
        s.outputSymbol, s.tokenAmountUnit, s.branchGroup, s.collateralSymbol,
        s.rangeLowFormula, s.rangeHighFormula, s.loopIterations, s.fundedByPriorSell,
        s.slippageBps, s.deepLinkUrl,
      ])
    : [];
  const edges = Array.isArray(spec.executionEdges)
    ? spec.executionEdges.map((e) => [e.from, e.to, e.kind, e.amountFormula, e.sharePctFormula])
    : [];
  return JSON.stringify([
    spec.projectionOnly,
    spec.evaluatedSpotMint,
    spec.evaluatedSpotSymbol,
    spec.evaluatedSpotPriceUsd,
    spec.swapTargetPoolAddress,
    spec.swapTargetSymbol,
    inputs,
    computed,
    steps,
    edges,
  ]);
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

  const knownPools = primaryPool ? [primaryPool, ...rawPools] : rawPools;
  const boundScan = rebindMultiPoolScan(market?.multiPoolScan, knownPools);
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
    ...(boundScan ? { multiPoolScan: boundScan } : {}),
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
  const collectPool = (raw: unknown) => {
    const pool = raw as Partial<SolanaPool> | null;
    collect(pool?.observation?.observedAt);
    collect(pool?.clmmObservation?.observedAt);
    collect(pool?.feeObservation?.observedAt);
  };
  for (const raw of [market.primaryPool, ...market.pools]) {
    collectPool(raw);
  }
  const rawScan = market.multiPoolScan as MultiPoolScanEvidence | undefined;
  if (rawScan && typeof rawScan === "object") {
    collectPool(rawScan.primaryCrypto?.pool);
    collectPool(rawScan.secondaryCrypto?.pool);
    collectPool(rawScan.goldRwa?.pool);
    collectPool(rawScan.equityRwa?.pool);
  }
  const jup = market.jupiter as GatheredEvidence["jupiter"];
  collect(jup?.quote?.observedAt);
  if (typeof jup?.fetchedAt === "string") collect(Date.parse(jup.fetchedAt));
  const risk = market.risk as (GatheredEvidence["risk"] & { fetchedAt?: unknown }) | null | undefined;
  if (typeof risk?.onChain?.fetchedAt === "string") collect(Date.parse(risk.onChain.fetchedAt));
  if (typeof risk?.fetchedAt === "string") collect(Date.parse(risk.fetchedAt));
  if ("jupiterByMint" in market && market.jupiterByMint && typeof market.jupiterByMint === "object") {
    for (const bundle of Object.values(market.jupiterByMint)) {
      collect(bundle?.quote?.observedAt);
      if (typeof bundle?.fetchedAt === "string") collect(Date.parse(bundle.fetchedAt));
    }
  }
  const wallNow = Date.now();
  const maxObs = timestamps.length ? Math.max(...timestamps) : 0;
  const snapshotNow = maxObs > 0 && maxObs <= wallNow ? maxObs : wallNow;
  const blocked = projectionReason(spec, snapshotNow);
  if (maxObs > wallNow || (blocked && blocked !== spec.projectionOnly)) return { spec, recompiled: false };

  const validated = validateStrategyIR(source.ir);
  if (!validated.ok || !validated.ir) return { spec, recompiled: false };

  const evidence = reconstructEvidenceFromSpec(spec);
  if (market.multiPoolScan && !evidence.multiPoolScan) {
    return { spec, recompiled: false };
  }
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
  if (semanticStepSignature(compiled.spec) !== semanticStepSignature(spec)) {
    return { spec, recompiled: false };
  }
  // Keep even older snapshots' original IR, pool order, and observation timestamps in the binding.
  if (compiled.spec.strategySource) {
    compiled.spec.strategySource.ir = source.ir;
    compiled.spec.strategySource.market = market;
    compiled.spec.strategySource.executionBinding = executionBinding(compiled.spec);
    if (compiled.spec.strategySource.executionBinding !== source.executionBinding) {
      return { spec, recompiled: false };
    }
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
