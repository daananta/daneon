import type { GenUiStrategySource } from "@/lib/genui-engine";
import type { GatheredEvidence, MultiPoolScanEvidence } from "@/lib/genui/types";
import { computeClmmSmoothEffectiveApr } from "@/lib/harness/quant-calculator";
import { SOL_MINT } from "@/lib/solana-onchain";
import type { SolanaPool } from "@/lib/types";
import { resolveKnownMint, underlyingOf } from "./formula-helpers";
import type { ConditionalTriggerLeg, StrategyIR, StrategyLeg } from "./schema";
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
  const downstreamShareByLegId = new Map<string, number>();
  for (const leg of sortedLegs) {
    if (leg.kind !== "borrow" && leg.kind !== "conditional-trigger" && leg.funding.source === "leg") {
      const list = downstreamFundedByLegId.get(leg.funding.legId) ?? [];
      list.push(leg.id);
      downstreamFundedByLegId.set(leg.funding.legId, list);
      downstreamShareByLegId.set(
        leg.funding.legId,
        (downstreamShareByLegId.get(leg.funding.legId) ?? 0) + leg.funding.sharePct,
      );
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
  const add = (p: SolanaPool | null | undefined) => {
    if (!p || !Number.isFinite(p.priceUsd) || p.priceUsd <= 0) return;
    const sym = p.baseSymbol.trim().toUpperCase();
    if (sym && !map.has(sym)) map.set(sym, p);
  };
  add(evidence.primaryPool);
  for (const p of evidence.pools) add(p);
  if (evidence.poolsByMint) {
    for (const p of Object.values(evidence.poolsByMint)) add(p);
  }
  return map;
}

export function resolvePrimaryAssetBinding(
  ir: StrategyIR,
  evidence: GatheredEvidence,
): PrimaryAssetBinding {
  const req = extractRequiredAssets(ir);
  const targetSym = req.primaryAsset;
  const targetUpper = underlyingOf(targetSym);
  const poolMap = buildPoolBySymbolMap(evidence);

  const matchedPool =
    poolMap.get(targetSym.toUpperCase()) ??
    poolMap.get(targetUpper) ??
    (evidence.primaryPool && underlyingOf(evidence.primaryPool.baseSymbol) === targetUpper
      ? evidence.primaryPool
      : null);

  const fallbackPool = matchedPool ?? evidence.primaryPool ?? evidence.pools[0] ?? null;
  const poolMatches =
    Boolean(matchedPool) ||
    (fallbackPool !== null && underlyingOf(fallbackPool.baseSymbol) === targetUpper);

  const pool = poolMatches ? (matchedPool ?? fallbackPool) : null;
  const priceUsd =
    pool && Number.isFinite(pool.priceUsd) && pool.priceUsd > 0
      ? pool.priceUsd
      : targetUpper === "PAXG"
        ? 3_000
        : targetUpper === "SOL"
          ? 150
          : 1;
  const mint = pool?.baseMint ?? resolveKnownMint(targetSym) ?? SOL_MINT;

  return {
    symbol: pool?.baseSymbol ?? targetSym,
    mint,
    priceUsd,
    ...(pool?.address ? { poolAddress: pool.address } : {}),
    pool,
  };
}

export function buildFallbackMultiPoolScan(
  primary: PrimaryAssetBinding,
  evidence: GatheredEvidence,
): MultiPoolScanEvidence {
  const solPool: SolanaPool = primary.pool ?? {
    address: primary.poolAddress ?? "HJPjoWUrhoZzkNfRpHuieeFk9WcZWjwy6PBjZ81ngndJ",
    name: `${primary.symbol} / USDC`,
    baseSymbol: primary.symbol,
    quoteSymbol: "USDC",
    baseMint: primary.mint,
    quoteMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    dexId: "orca",
    dexName: "Orca",
    priceUsd: primary.priceUsd,
    priceChange24h: 0,
    volume24hUsd: 25_000_000,
    reserveUsd: 15_000_000,
    buys24h: 6_200,
    sells24h: 5_800,
    feeTierBps: 25,
    estimatedBaseApr: 48,
    fdvUsd: 0,
    poolCreatedAt: "2024-01-01T00:00:00Z",
    healthScore: 90,
    healthLabel: "Strong",
    isSolPaired: false,
    geckoTerminalUrl: "https://www.geckoterminal.com/solana/pools/HJPjoWUrhoZzkNfRpHuieeFk9WcZWjwy6PBjZ81ngndJ",
    jupiterSwapUrl: `https://jup.ag/swap/USDC-${primary.symbol}`,
  };
  const baseApr = Math.max(15, solPool.estimatedBaseApr || 48);
  const aprAt = (r: number) =>
    computeClmmSmoothEffectiveApr({
      spotPrice: solPool.priceUsd,
      lowerPrice: solPool.priceUsd * (1 - r),
      upperPrice: solPool.priceUsd * (1 + r),
      baseAprPct: baseApr,
    }).effectiveAprPct;
  const goldPool = evidence.pools.find((p) => p.baseSymbol.toUpperCase() === "PAXG") ?? null;

  return {
    primaryCrypto: {
      pool: solPool,
      category: "crypto-major",
      sigmaAnnualPct: evidence.volatility?.sigmaAnnualPct ?? 72,
      maxDrawdown90dPct: evidence.volatility?.maxDrawdown90dPct ?? 28,
      smoothAprWidePct: aprAt(0.35),
      smoothAprMidPct: aprAt(0.22),
      smoothAprTightPct: aprAt(0.12),
    },
    secondaryCrypto: null,
    goldRwa: goldPool
      ? {
          pool: goldPool,
          category: "rwa-gold",
          sigmaAnnualPct: 14,
          maxDrawdown90dPct: 6,
          smoothAprWidePct: 6,
          smoothAprMidPct: 8,
          smoothAprTightPct: 10,
        }
      : null,
    equityRwa: null,
    scannedCount: Math.max(evidence.pools.length, 12),
    filteredOutCount: 2,
    jupiterSlippagePct: evidence.jupiter?.quote.jupiterPriceImpactPct ?? 0.08,
    solCandles90d: evidence.ohlcvCandles ?? [],
    goldCandles90d: evidence.goldOhlcvCandles ?? [],
    ohlcvSource: evidence.ohlcvSource ?? "coingecko",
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
  const wanted = new Set<string>([
    primary.symbol.toUpperCase(),
    ir.capital.symbol.toUpperCase(),
    ...req.poolSymbols.map((s) => s.toUpperCase()),
  ]);
  for (const leg of ir.legs) {
    if (leg.kind === "spot" || leg.kind === "supply" || leg.kind === "dca") wanted.add(leg.asset.toUpperCase());
    else if (leg.kind === "stake") wanted.add(leg.outputAsset.toUpperCase());
    else if (leg.kind === "borrow") wanted.add(leg.borrowAsset.toUpperCase());
    else if (leg.kind === "clmm-lp") {
      wanted.add(leg.baseAsset.toUpperCase());
      wanted.add(leg.quoteAsset.toUpperCase());
    }
  }

  const compactPools: SolanaPool[] = [];
  const seenAddr = new Set<string>();
  const addPool = (p: SolanaPool | null | undefined) => {
    if (!p || !p.address || seenAddr.has(p.address)) return;
    if (wanted.has(p.baseSymbol.toUpperCase()) || compactPools.length < 4) {
      seenAddr.add(p.address);
      compactPools.push(p);
    }
  };
  addPool(primary.pool);
  addPool(evidence.primaryPool);
  for (const p of evidence.pools) {
    if (compactPools.length >= 12) break;
    if (wanted.has(p.baseSymbol.toUpperCase())) addPool(p);
  }
  if (evidence.poolsByMint) {
    for (const p of Object.values(evidence.poolsByMint)) {
      if (compactPools.length >= 12) break;
      if (wanted.has(p.baseSymbol.toUpperCase())) addPool(p);
    }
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
      ? (evidence.jupiter ?? (primary.mint ? evidence.jupiterByMint?.[primary.mint] : undefined))
      : undefined;

  return {
    compiledLocale,
    ir: ir as unknown as Record<string, unknown>,
    market: {
      primaryPool: primary.pool ?? evidence.primaryPool ?? null,
      pools: compactPools,
      ...(evidence.ohlcvSource ? { ohlcvSource: evidence.ohlcvSource } : {}),
      ...(compactScan ? { multiPoolScan: compactScan } : {}),
      ...(ir.mode === "token-audit" && evidence.risk ? { risk: evidence.risk } : {}),
      ...(auditJupiter ? { jupiter: auditJupiter } : {}),
    },
  };
}
