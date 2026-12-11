import type { GenUiAppSpec } from "@/lib/genui-engine";
import type { GatheredEvidence, MultiPoolScanEvidence } from "@/lib/genui/types";
import type { SolanaPool } from "@/lib/types";
import { compileStrategyIR } from "./compiler";
import { resolvePrimaryAssetBinding } from "./plan-helpers";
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

function reconstructEvidenceFromSpec(spec: GenUiAppSpec): GatheredEvidence {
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

  const btWidget = spec.widgets.find(
    (w): w is Extract<(typeof spec.widgets)[number], { type: "historical-backtest" }> =>
      w.type === "historical-backtest",
  );

  return {
    pools: rawPools,
    primaryPool,
    poolsByMint,
    risk: (market?.risk as GatheredEvidence["risk"]) ?? null,
    jupiter: (market?.jupiter as GatheredEvidence["jupiter"]) ?? null,
    volatility: null,
    ...(btWidget?.candles ? { ohlcvCandles: btWidget.candles } : {}),
    ...(btWidget?.source || market?.ohlcvSource
      ? { ohlcvSource: btWidget?.source ?? market?.ohlcvSource }
      : {}),
    ...(market?.multiPoolScan
      ? { multiPoolScan: market.multiPoolScan as MultiPoolScanEvidence }
      : {}),
  };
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
  const evidence = reconstructEvidenceFromSpec(spec);
  const primary = resolvePrimaryAssetBinding(parsed.ir, evidence);
  return buildDefaultTitle(parsed.ir, primary.symbol, targetLocale).title;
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
  if (!source) return { spec, recompiled: false };

  const validated = validateStrategyIR(source.ir);
  if (!validated.ok || !validated.ir) return { spec, recompiled: false };

  const evidence = reconstructEvidenceFromSpec(spec);
  if (source.compiledLocale === targetLocale) {
    const primary = resolvePrimaryAssetBinding(validated.ir, evidence);
    return {
      spec,
      title: buildDefaultTitle(validated.ir, primary.symbol, targetLocale).title,
      recompiled: true,
    };
  }

  const compiled = compileStrategyIR(validated.ir, evidence, { targetLocale });
  return {
    spec: {
      ...compiled.spec,
      ...(spec.specId ? { specId: spec.specId } : {}),
    },
    title: compiled.title,
    recompiled: true,
  };
}
