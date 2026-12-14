import { replayEvidenceIssue, sameReplayMarket } from "@/lib/genui/replay-series";
import type { GatheredEvidence } from "@/lib/genui/types";
import { clmmVenue } from "@/lib/market-risk/pool-fees";
import { detectTokenImpersonation, USDC_MINT } from "@/lib/solana-assets";
import type { SolanaPool } from "@/lib/types";
import { sameOnChainAsset } from "./assets";
import { MissingMarketEvidence } from "./formula-helpers";
import type { ClmmLpLeg, StrategyIR } from "./schema";

export function singleLpReplay(ir: StrategyIR) {
  const leg = ir.legs[0];
  return ir.mode === "strategy" && ir.wantsBacktest90d && ir.legs.length === 1 &&
    leg.kind === "clmm-lp" && !ir.maxLossUsd ? leg : undefined;
}

/** Accept a pair from the request, never mints, price or venue supplied by the planner. */
export function explicitReplayPair(prompt: string) {
  const match = /(?:^|[\s$(])([\p{L}\p{N}_.-]{1,20})\s*\/\s*\$?([\p{L}\p{N}_-]{1,20})(?=$|[\s,.;!?±)])/u.exec(prompt);
  if (!match || /^\d+$/.test(match[1]) && /^\d+$/.test(match[2])) return;
  return { baseAsset: match[1].toUpperCase(), quoteAsset: match[2].toUpperCase() };
}

export function matchesReplayPair(pool: SolanaPool, leg: ClmmLpLeg): boolean {
  if (!pool.baseMint || !pool.quoteMint || pool.baseMint === pool.quoteMint || !pool.address ||
      !pool.dexId || pool.suspiciousFlags?.length || !sameOnChainAsset(pool.baseSymbol, leg.baseAsset) ||
      !sameOnChainAsset(pool.quoteSymbol, leg.quoteAsset)) return false;
  const base = detectTokenImpersonation(pool.baseSymbol, pool.baseMint);
  const quote = detectTokenImpersonation(pool.quoteSymbol, pool.quoteMint);
  return !(base.isFakeCanonical || base.isHomograph || quote.isFakeCanonical || quote.isHomograph);
}

export function replayCapitalSide(ir: StrategyIR): "base" | "quote" | undefined {
  const lp = singleLpReplay(ir);
  if (!lp || ir.capital.denomination !== "token") return;
  if (sameOnChainAsset(ir.capital.symbol, lp.baseAsset)) return "base";
  if (sameOnChainAsset(ir.capital.symbol, lp.quoteAsset)) return "quote";
}

/** The what-if model uses current prices. Only the historical replay sizes
 * the same quantity at the first matched close of the pair and USD series. */
export function replaySpotCapitalExpr(ir: StrategyIR, pool: SolanaPool | null) {
  const side = replayCapitalSide(ir);
  if (!side) return;
  const lp = singleLpReplay(ir);
  if (!lp || !pool || !matchesReplayPair(pool, lp)) throw new MissingMarketEvidence(ir.capital.symbol);
  if (side === "base") return "spotPrice";
  const price = pool.quotePriceUsd;
  if (!price || !Number.isFinite(price) || price <= 0) throw new MissingMarketEvidence(ir.capital.symbol);
  return String(price);
}

export function replayIssue(ir: StrategyIR, evidence: GatheredEvidence, pool: SolanaPool | null) {
  const lp = singleLpReplay(ir);
  if (!lp || lp.swapRatioToBasePct !== undefined) return "unsupported-strategy";
  if (!pool || !matchesReplayPair(pool, lp) || evidence.ohlcvSource === "pool-mismatch") return "pool-mismatch";
  if (ir.capital.denomination === "token" && !replayCapitalSide(ir)) return "unsupported-capital";
  if (evidence.ohlcvMarket) {
    if (!sameReplayMarket(evidence.ohlcvMarket, pool)) return "pool-mismatch";
    if (evidence.ohlcvCandles?.length) {
      const issue = replayEvidenceIssue(evidence.ohlcvMarket, evidence.ohlcvCandles, evidence.ohlcvSource);
      if (issue) return issue;
    }
    const requested = evidence.ohlcvMarket.requestedDays;
    if (requested !== undefined && requested !== ir.horizonDays) return "period-mismatch";
  } else if (pool.quoteMint !== USDC_MINT || ir.capital.denomination === "token") {
    // Older USD-only snapshots have no historical quote-token marks.
    return "missing-quote";
  }
}

/** A hypothetical CLMM price replay is possible on a spot-only pool. That
 * does not imply a matching deposit path or a verified yield on that venue. */
export function bindReplayVenue(ir: StrategyIR, evidence: GatheredEvidence, pool: SolanaPool | null): StrategyIR {
  const lp = singleLpReplay(ir);
  if (!lp) return ir;
  const canPlan = pool?.quoteMint === USDC_MINT && !!evidence.ohlcvCandles?.length &&
    !replayIssue(ir, evidence, pool);
  const venue = pool?.dexId ? clmmVenue(pool.dexId) : undefined;
  const dex: ClmmLpLeg["dex"] = canPlan && venue ? venue : "model";
  return { ...ir, legs: [{ ...lp, dex, ...(evidence.ohlcvMarket ? { poolAprPct: 0 } : {}) }] };
}
