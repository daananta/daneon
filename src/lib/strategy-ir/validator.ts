import { outgoingShares } from "./allocation";
import {
  defaultLiqThresholdForAsset,
  getLegPrimaryAsset,
  isStableAsset,
  normalizeAssetSymbol,
  normalizeLegFields,
} from "./assets";
import {
  StrategyIRSchema,
  type BorrowLeg,
  type ConditionalTriggerLeg,
  type StrategyIR,
  type StrategyLeg,
} from "./schema";

export {
  canonicalOnChainAsset,
  extractRequiredAssets,
  getLegPrimaryAsset,
  GOLD_RWA_SYMBOLS,
  isGoldRwaAsset,
  isLossBudgetMode,
  isStableAsset,
  LST_TO_UNDERLYING_MAP,
  normalizeAssetSymbol,
  resolveWalletAsset,
  sameOnChainAsset,
  sanitizeLegId,
  STABLE_ASSET_SYMBOLS,
  type RequiredAssetsSummary,
} from "./assets";

/** Each collateral position is indivisible until the IR can represent a shared debt ceiling. */
export function repeatedCollateral(ir: StrategyIR): string | undefined {
  const pledged = new Set<string>();
  for (const leg of ir.legs) {
    if (leg.kind !== "borrow") continue;
    if (pledged.has(leg.collateralLegId)) return leg.collateralLegId;
    pledged.add(leg.collateralLegId);
  }
}

export interface ValidationResult {
  ok: boolean;
  ir?: StrategyIR;
  errors: string[];
  warnings: string[];
}

function hasLegFunding(
  leg: StrategyLeg,
): leg is Exclude<StrategyLeg, BorrowLeg | ConditionalTriggerLeg> {
  return leg.kind !== "borrow" && leg.kind !== "conditional-trigger";
}

function round2(n: number): number {
  const v = Math.round(n * 100) / 100;
  return Object.is(v, -0) ? 0 : v;
}

/**
 * Pure TypeScript StrategyIR validator & normalizer (0 Regex).
 */
export function validateStrategyIR(raw: unknown): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  const parsed = StrategyIRSchema.safeParse(raw);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      errors.push(`${issue.path.join(".") || "ir"}: ${issue.message}`);
    }
    return { ok: false, errors, warnings };
  }

  const data = parsed.data;
  const dedupedCompareSymbols = data.compareSymbols
    ? Array.from(new Map(data.compareSymbols.map((s) => { const n = normalizeAssetSymbol(s); return [n.toUpperCase(), n] as const; })).values())
    : undefined;
  const ir: StrategyIR = {
    ...data,
    capital: { ...data.capital, symbol: normalizeAssetSymbol(data.capital.symbol) },
    ...(data.crashShockPct !== undefined ? { crashShockPct: -Math.abs(data.crashShockPct) } : {}),
    ...(dedupedCompareSymbols ? { compareSymbols: dedupedCompareSymbols } : {}),
    ...(data.whaleSymbol ? { whaleSymbol: normalizeAssetSymbol(data.whaleSymbol) } : {}),
    legs: data.legs.map(normalizeLegFields),
  };

  if (ir.shockRange.minPct >= ir.shockRange.maxPct) {
    errors.push("shockRange.minPct must be strictly less than shockRange.maxPct");
  }

  // Invariant 1: Hard ban on borrow legs when leverageAllowed === false
  if (!ir.leverageAllowed) {
    const borrows = ir.legs.filter((l) => l.kind === "borrow");
    if (borrows.length > 0) {
      errors.push(
        `leverageAllowed is false, but borrow leg(s) present: ${borrows.map((l) => l.id).join(", ")}. Use kind="supply" instead.`,
      );
    }
  }

  // Invariant 2: Unique, non-reserved leg IDs
  const legMap = new Map<string, StrategyLeg>();
  for (const leg of ir.legs) {
    if (leg.id === "wallet_root") {
      errors.push('leg.id "wallet_root" is reserved');
    } else if (legMap.has(leg.id)) {
      errors.push(`Duplicate leg.id: "${leg.id}"`);
    } else {
      legMap.set(leg.id, leg);
    }
  }

  if (ir.mode === "strategy" && ir.legs.length === 0 && ir.maxLossUsd === undefined) {
    errors.push("strategy mode requires at least 1 leg or maxLossUsd");
  }
  if (ir.mode === "token-audit" && ir.legs.length === 0) {
    errors.push("token-audit mode requires at least 1 spot leg");
  }
  if (ir.mode === "compare") {
    const cmp = ir.compareSymbols ?? [];
    if (ir.wantsBacktest90d) errors.push('compare mode cannot run a 90-day backtest (wantsBacktest90d=true). Use mode="strategy" with concrete legs (e.g. clmm-lp) instead.');
    if (ir.legs.length > 0 || ir.maxLossUsd !== undefined) errors.push('compare mode is only for comparing 2-4 token tickers side-by-side (no legs/maxLossUsd). Use mode="strategy" to compare strategies like LP vs HODL.');
    if (ir.capital.amount > 0) errors.push('compare mode must have capital.amount=0. If the user provided capital for a strategy (e.g. LP vs Spot HODL), use mode="strategy" with legs.');
    if (cmp.length < 2) errors.push('compare mode requires at least 2 distinct compareSymbols (e.g. ["SOL","PAXG","JUP"])');
    else if (cmp.length === 2 && cmp.filter((s) => !isStableAsset(s)).length === 1) {
      errors.push(`compare mode cannot compare a single trading pair (${cmp.join("/")}). For a trading pair like SOL/USDC CLMM LP vs HODL, use mode="strategy" with a clmm-lp leg.`);
    }
  }

  // Invariant 3: Reference integrity & per-leg domain rules
  const repeated = repeatedCollateral(ir);
  if (repeated !== undefined) errors.push(`Collateral "${repeated}" backs multiple loans`);
  errors.push(...outgoingShares(ir.legs).errors);
  const repayTargetSeen = new Set<string>();
  for (const leg of ir.legs) {
    if (hasLegFunding(leg) && leg.funding.source === "leg") {
      const src = legMap.get(leg.funding.legId);
      if (!src) errors.push(`Leg "${leg.id}" references missing funding.legId "${leg.funding.legId}"`);
      else if (src.id === leg.id) errors.push(`Leg "${leg.id}" cannot fund itself`);
      else if (src.kind === "conditional-trigger") errors.push(`Leg "${leg.id}" cannot be funded by trigger "${src.id}"`);
      else if (src.kind === "borrow" && (src.loopIterations ?? 1) >= 2) {
        errors.push(`Leg "${leg.id}" cannot draw funding from looped borrow "${src.id}" (loopIterations >= 2 recycles all debt into collateral)`);
      }
    }
    if (leg.kind === "borrow") {
      const col = legMap.get(leg.collateralLegId);
      if (!col) errors.push(`Borrow "${leg.id}" references missing collateralLegId "${leg.collateralLegId}"`);
      else if (col.id === leg.id) errors.push(`Borrow "${leg.id}" cannot collateralize itself`);
      else if (col.kind !== "spot" && col.kind !== "stake" && col.kind !== "supply" && col.kind !== "reserve") {
        errors.push(`Borrow "${leg.id}" cannot use "${col.id}" (${col.kind}) as collateral`);
      } else {
        const liqThreshold = leg.liquidationThresholdPct ?? defaultLiqThresholdForAsset(getLegPrimaryAsset(col));
        if (leg.ltvPct >= liqThreshold) {
          errors.push(`Borrow "${leg.id}" ltvPct (${leg.ltvPct}%) must be < liquidationThresholdPct (${liqThreshold}%)`);
        }
      }
    }
    if (leg.kind === "clmm-lp" && leg.dex === "model" &&
        (!ir.wantsBacktest90d || ir.mode !== "strategy" || ir.legs.length !== 1 || ir.maxLossUsd)) {
      errors.push("A hypothetical CLMM is only valid for a standalone LP replay.");
    }
    if (leg.kind === "clmm-lp" && leg.baseAsset.toUpperCase() === leg.quoteAsset.toUpperCase()) {
      errors.push(`CLMM LP "${leg.id}" has identical baseAsset and quoteAsset ("${leg.baseAsset}")`);
    }
    if (leg.kind === "conditional-trigger") {
      const src = legMap.get(leg.sourceLegId);
      if (!src) errors.push(`Trigger "${leg.id}" references missing sourceLegId "${leg.sourceLegId}"`);
      if (leg.action === "repay") {
        if (src && src.kind !== "reserve" && src.kind !== "supply" && src.kind !== "spot") {
          errors.push(`Repay trigger "${leg.id}" sourceLegId "${leg.sourceLegId}" (${src.kind}) must be reserve, supply, or spot`);
        }
        if (!leg.targetLegId) errors.push(`Repay trigger "${leg.id}" requires targetLegId pointing to a borrow leg`);
      }
      if (leg.targetLegId !== undefined) {
        const tgt = legMap.get(leg.targetLegId);
        if (!tgt) errors.push(`Trigger "${leg.id}" references missing targetLegId "${leg.targetLegId}"`);
        else if (leg.action === "repay" && tgt.kind !== "borrow") {
          errors.push(`Repay trigger "${leg.id}" targetLegId "${leg.targetLegId}" must be a borrow leg`);
        } else if (leg.action === "repay" && tgt.kind === "borrow") {
          if (leg.sourceLegId === tgt.id || leg.sourceLegId === tgt.collateralLegId) {
            errors.push(`Repay trigger "${leg.id}" cannot use "${leg.sourceLegId}" to repay its own borrow "${tgt.id}"`);
          }
          const lockedInLoop = ir.legs.find(
            (b) => b.kind === "borrow" && b.collateralLegId === leg.sourceLegId && (b.loopIterations ?? 1) >= 2,
          );
          if (lockedInLoop) {
            errors.push(
              `Repay trigger "${leg.id}" cannot draw from "${leg.sourceLegId}" because it is locked as looped collateral for "${lockedInLoop.id}"`,
            );
          }
          if (repayTargetSeen.has(tgt.id)) errors.push(`Multiple repay triggers target borrow leg "${tgt.id}"`);
          else repayTargetSeen.add(tgt.id);
        }
      }
    }
  }


  // Invariant 4: Acyclic DAG check
  const adj = new Map<string, string[]>();
  for (const leg of ir.legs) adj.set(leg.id, []);
  for (const leg of ir.legs) {
    if (hasLegFunding(leg) && leg.funding.source === "leg" && legMap.has(leg.funding.legId)) {
      adj.get(leg.funding.legId)!.push(leg.id);
    }
    if (leg.kind === "borrow" && legMap.has(leg.collateralLegId)) {
      adj.get(leg.collateralLegId)!.push(leg.id);
    }
    if (leg.kind === "conditional-trigger") {
      if (legMap.has(leg.sourceLegId)) adj.get(leg.sourceLegId)!.push(leg.id);
      if (leg.targetLegId && legMap.has(leg.targetLegId) && leg.targetLegId !== leg.sourceLegId) {
        adj.get(leg.targetLegId)!.push(leg.id);
        if (leg.action === "repay" && legMap.has(leg.sourceLegId)) {
          adj.get(leg.targetLegId)!.push(leg.sourceLegId);
          let anc: StrategyLeg | undefined = legMap.get(leg.sourceLegId);
          const seenAnc = new Set<string>();
          while (anc && !seenAnc.has(anc.id)) {
            seenAnc.add(anc.id);
            if (anc.kind === "borrow") {
              if (anc.id !== leg.targetLegId) adj.get(anc.id)!.push(leg.targetLegId);
              break;
            }
            anc = hasLegFunding(anc) && anc.funding.source === "leg" ? legMap.get(anc.funding.legId) : undefined;
          }
        }
      }
    }
  }
  const visit = new Map<string, 0 | 1 | 2>();
  for (const leg of ir.legs) visit.set(leg.id, 0);
  const dfs = (u: string) => {
    visit.set(u, 1);
    for (const v of adj.get(u) ?? []) {
      const st = visit.get(v) ?? 0;
      if (st === 1) errors.push(`Cyclic dependency involving "${u}" -> "${v}"`);
      else if (st === 0) dfs(v);
    }
    visit.set(u, 2);
  };
  for (const leg of ir.legs) {
    if (visit.get(leg.id) === 0) dfs(leg.id);
  }

  // Invariant 5: Normalize wallet-funded leg weights to exact 100%
  const walletLegs = ir.legs.filter(
    (l): l is Exclude<StrategyLeg, BorrowLeg | ConditionalTriggerLeg> =>
      hasLegFunding(l) && l.funding.source === "wallet",
  );
  if (walletLegs.length > 0) {
    const rawSum = walletLegs.reduce(
      (acc, l) => acc + (l.funding.source === "wallet" ? l.funding.weightPct : 0),
      0,
    );
    if (rawSum <= 0) {
      errors.push("Sum of wallet-funded leg weights must be > 0");
    } else if (Math.abs(rawSum - 100) > 1e-6) {
      if (Math.abs(rawSum - 100) > 5) {
        warnings.push(`Normalized wallet leg weights from ${round2(rawSum)}% to 100%`);
      }
      let allocated = 0;
      for (let i = 0; i < walletLegs.length; i += 1) {
        const leg = walletLegs[i];
        const prevW = leg.funding.source === "wallet" ? leg.funding.weightPct : 0;
        const nextW =
          i === walletLegs.length - 1
            ? round2(Math.max(0, 100 - allocated))
            : round2((prevW / rawSum) * 100);
        allocated += nextW;
        leg.funding = { source: "wallet", weightPct: nextW };
        if (leg.kind === "spot" && leg.weightPct !== undefined) leg.weightPct = nextW;
      }
    }
  }

  // Invariant 6: Normalize DCA tranches to exact 100% and descending triggerDropPct
  for (const leg of ir.legs) {
    if (leg.kind === "dca") {
      const tSum = leg.tranches.reduce((acc, t) => acc + t.weightPct, 0);
      if (tSum <= 0) {
        errors.push(`DCA "${leg.id}" tranche weights must sum to > 0`);
      } else {
        let acc = 0;
        const norm = leg.tranches.map((t, idx) => {
          const w = idx === leg.tranches.length - 1 ? round2(Math.max(0, 100 - acc)) : round2((t.weightPct / tSum) * 100);
          acc += w;
          const drop = -Math.abs(t.triggerDropPct);
          return { weightPct: w, triggerDropPct: Object.is(drop, -0) ? 0 : drop };
        });
        norm.sort((a, b) => b.triggerDropPct - a.triggerDropPct);
        leg.tranches = norm;
      }
    }
  }

  return errors.length > 0 ? { ok: false, errors, warnings } : { ok: true, ir, errors, warnings };
}
