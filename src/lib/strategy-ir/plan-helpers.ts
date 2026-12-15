import { outgoingShares } from "./allocation";
import type { GenUiStrategySource } from "@/lib/genui-engine";
import type { GatheredEvidence, MultiPoolScanEvidence } from "@/lib/genui/types";
import { computeClmmSmoothEffectiveApr } from "@/lib/harness/quant-calculator";
import { clmmVenue, matchesLpVenue, verifiedClmm } from "@/lib/market-risk/pool-fees";
import { detectTokenImpersonation, RWA_SYMBOLS } from "@/lib/solana-assets";
import type { SolanaPool } from "@/lib/types";
import { canonicalOnChainAsset } from "./assets";
import { MissingMarketEvidence, resolveKnownMint } from "./formula-helpers";
import type { ConditionalTriggerLeg, StrategyIR, StrategyLeg } from "./schema";
import { singleLpReplay } from "./lp-replay";
import type { PrimaryAssetBinding } from "./types";
import { extractRequiredAssets, isLossBudgetMode } from "./validator";

export function buildLegTopologyMaps(sortedLegs: StrategyLeg[]): {
  downstreamFundedByLegId: Map<string, string[]>;
  downstreamShareByLegId: Map<string, number>;
  repayTriggerByBorrowId: Map<
    string,
    { triggerLegId: string; reserveLegId: string; triggerVar: string; direction: "drop" | "rise"; priorRepayVars: string[] }
  >;
} {
  const downstreamFundedByLegId = new Map<string, string[]>();
  const { totals: downstreamShareByLegId, errors } = outgoingShares(sortedLegs);
  if (errors.length) throw new Error(errors.join(" / "));
  for (const leg of sortedLegs) {
    if (leg.kind !== "borrow" && leg.kind !== "conditional-trigger" && leg.funding.source === "leg") {
      const list = downstreamFundedByLegId.get(leg.funding.legId) ?? [];
      list.push(leg.id);
      downstreamFundedByLegId.set(leg.funding.legId, list);
    }
  }

  const repayTriggerByBorrowId = new Map<
    string,
    { triggerLegId: string; reserveLegId: string; triggerVar: string; direction: "drop" | "rise"; priorRepayVars: string[] }
  >();
  const singleTrigger = sortedLegs.filter((l) => l.kind === "conditional-trigger").length === 1;
  const triggerByTargetBorrow = new Map<string, ConditionalTriggerLeg>();
  for (const leg of sortedLegs) {
    if (leg.kind === "conditional-trigger" && leg.action === "repay" && leg.targetLegId) {
      triggerByTargetBorrow.set(leg.targetLegId, leg);
    }
  }
  const usedRepayVarsByReserve = new Map<string, string[]>();
  for (const leg of sortedLegs) {
    if (leg.kind !== "borrow") continue;
    const trig = triggerByTargetBorrow.get(leg.id);
    if (!trig) continue;
    const prior = [...(usedRepayVarsByReserve.get(trig.sourceLegId) ?? [])];
    repayTriggerByBorrowId.set(leg.id, {
      triggerLegId: trig.id,
      reserveLegId: trig.sourceLegId,
      triggerVar: singleTrigger ? "triggerPct" : `${trig.id}_trigPct`,
      direction: trig.direction,
      priorRepayVars: prior,
    });
    usedRepayVarsByReserve.set(trig.sourceLegId, [...prior, `${leg.id}_repayUsed`]);
  }
  return { downstreamFundedByLegId, downstreamShareByLegId, repayTriggerByBorrowId };
}

export function buildPoolBySymbolMap(evidence: GatheredEvidence): Map<string, SolanaPool> {
  const map = new Map<string, SolanaPool>();
  const ambiguous = new Set<string>();
  const add = (p: SolanaPool | null | undefined) => {
    if (!p || !Number.isFinite(p.priceUsd) || p.priceUsd <= 0) return;
    const sym = p.baseSymbol.trim().toUpperCase();
    const identity = detectTokenImpersonation(sym, p.baseMint);
    if (!p.baseMint || !p.address || p.suspiciousFlags?.length || identity.isFakeCanonical || identity.isHomograph) return;
    if ((sym === "JITOSOL" || sym === "MSOL" || sym === "BSOL") && resolveKnownMint(sym) !== p.baseMint) return;
    const existing = map.get(sym);
    if (existing && existing !== evidence.primaryPool && existing.baseMint !== p.baseMint) {
      ambiguous.add(sym);
      map.delete(sym);
    }
    if (sym && !ambiguous.has(sym) && !map.has(sym)) map.set(sym, p);
  };
  add(evidence.primaryPool);
  for (const p of evidence.pools) add(p);
  if (evidence.poolsByMint) {
    for (const p of Object.values(evidence.poolsByMint)) add(p);
  }
  return map;
}

// The compiler also runs in the browser. Importing genui/tools here would
// bundle the server RPC SDKs. Keep this predicate in sync via the PR 4.2 tests.
function isTrustedPoolForBaseSymbol(pool: SolanaPool, symbol: string): boolean {
  if (!pool.baseMint || pool.suspiciousFlags?.length || !Number.isFinite(pool.priceUsd) || pool.priceUsd <= 0) return false;
  const target = symbol.trim().replace(/^\$+/, "").toUpperCase();
  const base = (pool.baseSymbol ?? "").trim().replace(/^\$+/, "").toUpperCase();
  const sol = target === "SOL" || target === "WSOL";
  if (!target || (base !== target && !(sol && (base === "SOL" || base === "WSOL")))) return false;
  if (sol && pool.priceUsd > 2_000) return false;
  if (RWA_SYMBOLS.has((pool.quoteSymbol ?? "").trim().toUpperCase()) && !RWA_SYMBOLS.has(target)) return false;
  const identity = detectTokenImpersonation(base, pool.baseMint);
  return !identity.isFakeCanonical && !identity.isHomograph;
}

export function resolveMintFromEvidence(
  symbol: string,
  evidence?: GatheredEvidence,
  primary?: PrimaryAssetBinding,
): string | undefined {
  const known = resolveKnownMint(symbol);
  if (known) return known;
  // canonicalOnChainAsset treats an empty ticker as SOL for display.
  if (!symbol.trim().replace(/^\$+/, "")) return undefined;
  const asset = canonicalOnChainAsset(symbol);
  if (primary && canonicalOnChainAsset(primary.symbol) === asset) return primary.mint;

  const mints = new Set<string>();
  for (const pool of [...(evidence?.pools ?? []), ...Object.values(evidence?.poolsByMint ?? {})]) {
    if (!pool) continue;
    if (isTrustedPoolForBaseSymbol(pool, symbol)) mints.add(pool.baseMint);
    if (pool.quoteMint && pool.quoteSymbol && canonicalOnChainAsset(pool.quoteSymbol) === asset) {
      mints.add(pool.quoteMint);
    }
  }
  return mints.size === 1 ? mints.values().next().value : undefined;
}

export function resolvePrimaryAssetBinding(
  ir: StrategyIR,
  evidence: GatheredEvidence,
): PrimaryAssetBinding {
  const req = extractRequiredAssets(ir);
  const replay = singleLpReplay(ir);
  const targetSym = replay?.baseAsset ?? req.primaryAsset;
  const poolMap = buildPoolBySymbolMap(evidence);

  // An audit must be able to inspect an impostor at its exact mint. Do not
  // let that pool participate in pricing other strategies or assets.
  const auditPool = ir.mode === "token-audit" &&
    evidence.primaryPool?.baseSymbol.toUpperCase() === targetSym.toUpperCase()
    ? evidence.primaryPool : null;
  // A jitoSOL/SOL pool is not SOL/SOL. Only native SOL and its wrapper
  // share an identity for purposes of matching a historical market.
  const exact = poolMap.get(targetSym.toUpperCase());
  const solAlias = targetSym.toUpperCase() === "SOL" ? poolMap.get("WSOL")
    : targetSym.toUpperCase() === "WSOL" ? poolMap.get("SOL") : undefined;
  const matchedPool = auditPool ?? exact ?? solAlias;

  if (!matchedPool?.baseMint || !matchedPool.address || !Number.isFinite(matchedPool.priceUsd) || matchedPool.priceUsd <= 0) {
    throw new MissingMarketEvidence(targetSym);
  }
  return {
    symbol: matchedPool.baseSymbol,
    mint: matchedPool.baseMint,
    priceUsd: matchedPool.priceUsd,
    poolAddress: matchedPool.address,
    pool: matchedPool,
  };
}

export function buildFallbackMultiPoolScan(
  primary: PrimaryAssetBinding,
  evidence: GatheredEvidence,
): MultiPoolScanEvidence {
  const poolMap = buildPoolBySymbolMap(evidence);
  const solPool = poolMap.get("SOL") ?? poolMap.get("WSOL");
  if (!solPool) throw new MissingMarketEvidence("SOL");
  const goldPool = poolMap.get("PAXG");
  if (!goldPool) throw new MissingMarketEvidence("PAXG");
  const candidate = (pool: SolanaPool, category: "crypto-major" | "rwa-gold") => {
    const aprAt = (r: number) => computeClmmSmoothEffectiveApr({
      spotPrice: pool.priceUsd,
      lowerPrice: pool.priceUsd * (1 - r),
      upperPrice: pool.priceUsd * (1 + r),
      baseAprPct: pool.estimatedBaseApr ?? 0,
    }).effectiveAprPct;
    const vol = pool.address === primary.poolAddress && evidence.volatility?.source !== "fallback"
      ? evidence.volatility : null;
    return {
      pool, category,
      sigmaAnnualPct: vol?.sigmaAnnualPct ?? null,
      maxDrawdown90dPct: vol?.maxDrawdown90dPct ?? null,
      smoothAprWidePct: aprAt(0.35),
      smoothAprMidPct: aprAt(0.22),
      smoothAprTightPct: aprAt(0.12),
    };
  };
  const jupiter = evidence.jupiter?.quote;
  return {
    primaryCrypto: candidate(solPool, "crypto-major"),
    secondaryCrypto: null,
    goldRwa: candidate(goldPool, "rwa-gold"),
    equityRwa: null,
    scannedCount: new Set([...evidence.pools, solPool, goldPool].map((p) => p.address)).size,
    filteredOutCount: 0,
    jupiterSlippagePct: jupiter?.source === "jupiter-live" && jupiter.outputMint === solPool.baseMint
      ? jupiter.jupiterPriceImpactPct : null,
    solCandles90d: evidence.ohlcvCandles ?? [],
    goldCandles90d: evidence.goldOhlcvCandles ?? [],
    ohlcvSource: evidence.ohlcvSource ?? "unavailable",
  };
}

export function topologicalSortLegs(legs: StrategyLeg[]): StrategyLeg[] {
  const byId = new Map(legs.map((l) => [l.id, l]));
  const extraDeps = new Map<string, string[]>();
  const addDep = (id: string, dep: string) => {
    const list = extraDeps.get(id) ?? [];
    if (!list.includes(dep)) list.push(dep);
    extraDeps.set(id, list);
  };
  for (const leg of legs) {
    if (leg.kind === "conditional-trigger" && leg.action === "repay" && leg.targetLegId) {
      addDep(leg.sourceLegId, leg.targetLegId);
      let anc: StrategyLeg | undefined = byId.get(leg.sourceLegId);
      const seen = new Set<string>();
      while (anc && !seen.has(anc.id)) {
        seen.add(anc.id);
        if (anc.kind === "borrow") {
          if (anc.id !== leg.targetLegId) addDep(leg.targetLegId, anc.id);
          break;
        }
        anc = anc.kind !== "conditional-trigger" && anc.funding.source === "leg" ? byId.get(anc.funding.legId) : undefined;
      }
    }
  }
  const visited = new Set<string>();
  const out: StrategyLeg[] = [];
  const visit = (leg: StrategyLeg) => {
    if (visited.has(leg.id)) return;
    visited.add(leg.id);
    if (leg.kind === "borrow") {
      const col = byId.get(leg.collateralLegId);
      if (col) visit(col);
    } else if (leg.kind === "conditional-trigger") {
      const src = byId.get(leg.sourceLegId);
      if (src) visit(src);
      if (leg.targetLegId) {
        const tgt = byId.get(leg.targetLegId);
        if (tgt) visit(tgt);
      }
    } else if (leg.funding.source === "leg") {
      const src = byId.get(leg.funding.legId);
      if (src) visit(src);
    }
    for (const depId of extraDeps.get(leg.id) ?? []) {
      const dep = byId.get(depId);
      if (dep) visit(dep);
    }
    out.push(leg);
  };
  for (const l of legs) if (l.kind !== "conditional-trigger") visit(l);
  for (const l of legs) if (l.kind === "conditional-trigger") visit(l);
  return out;
}

export function legShortLabel(leg: StrategyLeg, isVi = false): string {
  switch (leg.kind) {
    case "spot":
    case "reserve":
      return leg.asset;
    case "stake":
      return leg.outputAsset;
    case "supply":
      return isVi ? `gửi ${leg.asset}` : `${leg.asset} Supply`;
    case "borrow":
      return isVi ? `vay ${leg.borrowAsset}` : `${leg.borrowAsset} Borrow`;
    case "clmm-lp":
      return `${leg.baseAsset}/${leg.quoteAsset} LP`;
    case "dca":
      return `DCA ${leg.asset}`;
    case "conditional-trigger":
      return leg.action;
  }
}

/**
 * Builds a compact, JSON-serializable snapshot attached to `GenUiAppSpec.strategySource`
 * so the UI can re-compile in 0ms on `EN ↔ VI` toggle without network calls or bulky candles.
 */
export function buildStrategySourceSnapshot(params: {
  ir: StrategyIR;
  compiledLocale: "vi" | "en";
  evidence: GatheredEvidence;
  primary: PrimaryAssetBinding;
}): GenUiStrategySource {
  const { ir, compiledLocale, evidence, primary } = params;
  const req = extractRequiredAssets(ir);
  const wanted = new Set([primary.symbol, ir.capital.symbol, ...req.poolSymbols].map(canonicalOnChainAsset));
  for (const leg of ir.legs) {
    if (leg.kind === "spot" || leg.kind === "supply" || leg.kind === "dca") wanted.add(canonicalOnChainAsset(leg.asset));
    else if (leg.kind === "stake") wanted.add(canonicalOnChainAsset(leg.outputAsset));
    else if (leg.kind === "borrow") wanted.add(canonicalOnChainAsset(leg.borrowAsset));
    else if (leg.kind === "clmm-lp") {
      wanted.add(canonicalOnChainAsset(leg.baseAsset));
      wanted.add(canonicalOnChainAsset(leg.quoteAsset));
    }
  }

  const compactPools: SolanaPool[] = [];
  const seenAddr = new Set<string>();
  const addPool = (p: SolanaPool | null | undefined) => {
    if (compactPools.length >= 12 || !p?.address || seenAddr.has(p.address)) return;
    seenAddr.add(p.address);
    compactPools.push(p);
  };
  // Keep anchors and explicit LP venues before filling the snapshot with alternate pools.
  addPool(primary.pool);
  addPool(evidence.primaryPool);
  for (const leg of ir.legs) {
    if (leg.kind !== "clmm-lp" || leg.dex === "model") continue;
    const base = canonicalOnChainAsset(leg.baseAsset);
    const quote = canonicalOnChainAsset(leg.quoteAsset);
    const candidates = evidence.pools
      .filter(p => canonicalOnChainAsset(p.baseSymbol) === base &&
        canonicalOnChainAsset(p.quoteSymbol) === quote && matchesLpVenue(p.dexId, leg.dex))
      .sort((a, b) => {
        const aVer = verifiedClmm(a, a.baseMint, a.quoteMint) ? 1 : 0;
        const bVer = verifiedClmm(b, b.baseMint, b.quoteMint) ? 1 : 0;
        if (aVer !== bVer) return bVer - aVer;
        const aVenue = clmmVenue(a.dexId) === leg.dex ? 1 : 0;
        const bVenue = clmmVenue(b.dexId) === leg.dex ? 1 : 0;
        if (aVenue !== bVenue) return bVenue - aVenue;
        return (b.reserveUsd ?? 0) - (a.reserveUsd ?? 0);
      });
    addPool(candidates[0]);
  }
  const byMint = Object.values(evidence.poolsByMint ?? {});
  for (const symbol of wanted) {
    const matches = (p: SolanaPool) => canonicalOnChainAsset(p.baseSymbol) === symbol;
    addPool(byMint.find(matches) ?? evidence.pools.find(matches));
  }
  for (const p of [...evidence.pools, ...byMint]) {
    if (compactPools.length >= 12) break;
    if (wanted.has(canonicalOnChainAsset(p.baseSymbol))) addPool(p);
  }

  let compactScan: MultiPoolScanEvidence | undefined;
  if (isLossBudgetMode(ir) && evidence.multiPoolScan) {
    compactScan = {
      ...evidence.multiPoolScan,
      solCandles90d: [],
      goldCandles90d: [],
    };
  }

  const auditJupiter =
    ir.mode === "token-audit"
      ? [evidence.jupiterByMint?.[primary.mint], evidence.jupiter].find(j => j?.quote.outputMint === primary.mint)
      : undefined;

  return {
    planVersion: 2,
    compiledLocale,
    ir: ir as unknown as Record<string, unknown>,
    market: {
      primaryPool: primary.pool ?? evidence.primaryPool ?? null,
      pools: compactPools,
      ...(evidence.ohlcvSource ? { ohlcvSource: evidence.ohlcvSource } : {}),
      ...(compactScan ? { multiPoolScan: compactScan } : {}),
      ...(ir.mode === "token-audit" && evidence.risk?.mint === primary.mint ? { risk: evidence.risk } : {}),
      ...(auditJupiter ? { jupiter: auditJupiter } : {}),
    },
  };
}
