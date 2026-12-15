import type { GenUiAppSpec } from "../genui-engine";
import { isReplayProvider, replayEvidenceIssue, sameReplayMarket } from "./replay-series";

export function normalizeSpotAssetSymbol(symbol: string | null | undefined): string {
  const clean = (symbol ?? "").trim().replace(/^\$+/, "").toUpperCase();
  return clean === "WSOL" ? "SOL" : clean;
}

/** Only the single-LP model consumes a captured pair. A presentation patch
 * may retain the bound market after dropping the original strategy IR. */
export function requiresLpReplay(spec: GenUiAppSpec) {
  if (!spec || typeof spec !== "object" || !Array.isArray(spec.widgets)) return false;
  const ir = spec.strategySource?.ir;
  return (ir?.wantsBacktest90d === true && Array.isArray(ir.legs) && ir.legs.length === 1 &&
    ir.legs[0]?.kind === "clmm-lp") ||
    spec.widgets.some(w => w?.type === "historical-backtest" && w.market !== undefined);
}

/** A missing or relabeled widget must not turn a replay into an ordinary deposit. */
export function invalidLpReplayStructure(spec: GenUiAppSpec) {
  if (!spec || typeof spec !== "object" || !Array.isArray(spec.widgets)) return true;
  const histories = spec.widgets.filter(w => w?.type === "historical-backtest");
  if (!requiresLpReplay(spec) && !histories.some(w => w.strategy === "clmm-lp")) return false;
  return histories.length !== 1 || histories[0].strategy !== "clmm-lp" || !Array.isArray(histories[0].candles);
}

/** Reject stale workspaces carrying the old base-only USD replay for a
 * volatile pair, or any snapshot whose identity no longer agrees with its chart. */
export function replayBindingIssue(spec: GenUiAppSpec) {
  if (!spec || typeof spec !== "object" || !Array.isArray(spec.widgets) || !Array.isArray(spec.inputs)) {
    return "invalid-replay";
  }
  if (invalidLpReplayStructure(spec)) return "invalid-replay";
  const replay = spec.widgets.find(w => w?.type === "historical-backtest" && w.strategy === "clmm-lp");
  if (replay?.type !== "historical-backtest") return;
  const market = replay.market;
  const snapshot = spec.strategySource?.market?.primaryPool;
  if (replay.isSyntheticFallback || replay.source === "fallback") return "synthetic-source";
  if (!replay.candles.length) {
    // Preserve the parser or provider's actual error when the row set was rejected.
    // A saved workspace can also omit the entire series to conserve storage.
    if (replay.source === "invalid-candle") return "invalid-candle";
    if (spec.executionSteps?.length || isReplayProvider(replay.source)) return "missing-intervals";
    return;
  }
  // A presentation patch may drop the IR. Its immutable widget must still
  // match the provider bound at capture, plus the IR snapshot when present.
  if (spec.strategySource && spec.strategySource.market?.ohlcvSource !== replay.source) return "unverified-source";
  if (!market) {
    if (replay.candles.some(c => !c || c.quoteUsd !== undefined || c.baseUsd !== undefined || c.directQuoteUsd !== undefined) ||
        (snapshot && typeof snapshot === "object" && "quoteSymbol" in snapshot && snapshot.quoteSymbol !== "USDC")) {
      return "missing-quote";
    }
    // Older USD-only observations may still support an analytical projection.
    if (!isReplayProvider(replay.source) && replay.source !== "CoinGecko Pro") return "unverified-source";
    return;
  }
  const issue = replayEvidenceIssue(market, replay.candles, replay.source, replay.isSyntheticFallback);
  if (issue) return issue;
  if (spec.strategySource && market.requestedDays !== undefined && market.requestedDays !== spec.strategySource.ir?.horizonDays) {
    return "period-mismatch";
  }
  if (replay.capitalSide) {
    const expected = replay.capitalSide === "base" ? market.baseSymbol : market.quoteSymbol;
    const unit = spec.inputs.find(i => i.key === replay.capitalVar)?.unit;
    if (normalizeSpotAssetSymbol(unit) !== normalizeSpotAssetSymbol(expected)) return "invalid-capital";
  }
  if (normalizeSpotAssetSymbol(replay.symbol) !== normalizeSpotAssetSymbol(market.baseSymbol) ||
      spec.evaluatedSpotMint !== market.baseMint || spec.swapTargetPoolAddress !== market.address ||
      (snapshot && !sameReplayMarket(market, snapshot))) {
    return "pool-mismatch";
  }
}
