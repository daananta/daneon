import { clmmVenue, verifiedClmm } from "@/lib/market-risk/pool-fees";
import { isWithinStablePeg, USD_PEGGED_MINTS } from "@/lib/solana-assets";
import type { ProjectionReason } from "./execution-availability";
import { retainedFraction, shareFraction } from "./allocation";
import type {
  GenUiAppSpec,
  GenUiComputedVar,
  GenUiExecutionEdgeSpec,
  GenUiExecutionStepSpec,
  GenUiInputSpec,
} from "@/lib/genui-engine";
import { MIN_RWA_RESERVE_USD, type GatheredEvidence } from "@/lib/genui/types";
import { attachAstPhysicsAudit } from "./ast-guard";
import {
  compactComputedVarsToLimit,
  finalizeExecutionStepsAndEdges,
} from "./computed-compactor";
import { precomputeWalletDerivedBudgets } from "./computed-inline";
import { runEconomicInvariantGuard } from "./economic-guard";
import {
  executionBinding,
  hasMissingRequiredStepMint,
  hasStablePegIssue,
} from "./execution-availability";
import { clampNum, MissingMarketEvidence, resolveAssetPriceExpr, stableMark, stableMarkText } from "./formula-helpers";
import { compileClmmLpLeg } from "./legs/clmm-lp";
import { compileDcaLeg } from "./legs/dca";
import { compileBorrowLeg, compileSupplyLeg } from "./legs/lending";
import { compileLossBudgetStrategy } from "./legs/loss-budget";
import { compileConditionalTriggerLeg, compileReserveLeg } from "./legs/reserve-trigger";
import { compileSpotLeg } from "./legs/spot";
import { compileStakeLeg } from "./legs/stake";
import { bindReplayVenue, replaySpotCapitalExpr } from "./lp-replay";
import { lowerExecutionPlan } from "./lowering";
import type { BorrowLeg, ConditionalTriggerLeg, StrategyIR, StrategyLeg } from "./schema";
import type {
  CompiledLegFragment,
  CompileStrategyOptions,
  CompileStrategyResult,
  LegCompileContext,
  StepIOContract,
} from "./types";
import { isLossBudgetMode, isStableAsset, repeatedCollateral } from "./validator";
import {
  buildFallbackMultiPoolScan,
  buildLegTopologyMaps,
  buildPoolBySymbolMap,
  buildStrategySourceSnapshot,
  legShortLabel,
  resolveMintFromEvidence,
  resolvePrimaryAssetBinding,
  topologicalSortLegs,
} from "./plan-helpers";
import { buildAstGroundedReplySummary } from "./summary-builder";
import { buildDefaultTitle, buildStrategyWidgets } from "./widget-builder";

export { resolvePrimaryAssetBinding } from "./plan-helpers";

/** Compile projections and execution instructions from the same validated strategy. */
export function compileStrategyIR(
  ir: StrategyIR,
  evidence: GatheredEvidence,
  options?: CompileStrategyOptions,
): CompileStrategyResult {
  const repeated = repeatedCollateral(ir);
  if (repeated !== undefined) throw new Error(`Collateral "${repeated}" backs multiple loans`);
  const effectiveLocale = options?.targetLocale ?? ir.locale;
  const now = options?.now ?? Date.now();
  const isVi = effectiveLocale === "vi";
  if (!Number.isFinite(ir.capital.amount) || ir.capital.amount <= 0) throw new MissingMarketEvidence("capital");
  const primary = resolvePrimaryAssetBinding(ir, evidence);
  ir = bindReplayVenue(ir, evidence, primary.pool);

  if (isLossBudgetMode(ir)) {
    const scan = evidence.multiPoolScan ?? buildFallbackMultiPoolScan(primary, evidence);
    const gold = scan.goldRwa?.pool;
    if (!gold || !Number.isFinite(gold.priceUsd) || gold.priceUsd <= 0 ||
        !Number.isFinite(gold.reserveUsd) || gold.reserveUsd < MIN_RWA_RESERVE_USD) {
      throw new MissingMarketEvidence("PAXG", gold?.reserveUsd ?? scan.goldReserveUsd);
    }
    return compileLossBudgetStrategy({ ir, scan, primary, evidence, targetLocale: effectiveLocale, now });
  }

  const resolveMint = (symbol: string) => resolveMintFromEvidence(symbol, evidence, primary);
  const poolBySymbol = buildPoolBySymbolMap(evidence);
  const sortedLegs = topologicalSortLegs(ir.legs);

  const walletLegs = sortedLegs
    .filter(
      (l): l is Exclude<StrategyLeg, BorrowLeg | ConditionalTriggerLeg> =>
        l.kind !== "borrow" && l.kind !== "conditional-trigger" && l.funding.source === "wallet",
    )
    // Always place `reserve` legs last so every active investment leg gets a 0–100% slider
    // and dragging any investment leg (e.g. PAXG) to 0% flows capital cleanly into USDC reserve.
    .sort((a, b) => (a.kind === "reserve" ? 1 : 0) - (b.kind === "reserve" ? 1 : 0));
  const hasWalletFanOut = walletLegs.length >= 2;

  const { downstreamFundedByLegId, downstreamShareByLegId, repayTriggerByBorrowId } =
    buildLegTopologyMaps(sortedLegs);

  const globalInputs: GenUiInputSpec[] = [];
  const globalComputed: GenUiComputedVar[] = [];

  const replaySpot = replaySpotCapitalExpr(ir, primary.pool);
  const isTokenDenom = ir.capital.denomination === "token";
  const allEvidencePools = [
    primary.pool,
    ...evidence.pools,
    ...Object.values(evidence.poolsByMint ?? {}),
  ].filter((p): p is NonNullable<typeof p> => Boolean(p));
  const stableMarkPools = replaySpot !== undefined && primary.pool ? [primary.pool] : allEvidencePools;
  const mark = isStableAsset(ir.capital.symbol)
    ? stableMark(ir.capital.symbol, stableMarkPools, now) : undefined;
  if (isTokenDenom) {
    const qtyDef = ir.capital.amount;
    const qtyStep = qtyDef >= 10 && Number.isInteger(qtyDef) ? 1 : Math.min(0.1, qtyDef);
    const capPriceExpr = replaySpot ?? resolveAssetPriceExpr(ir.capital.symbol, primary, poolBySymbol, now);
    globalInputs.push({
      key: "capitalQty", label: isVi ? `Số lượng ${ir.capital.symbol}` : `${ir.capital.symbol} Principal`,
      kind: "slider", min: qtyStep, max: Math.max(500, Math.ceil(qtyDef * 4)), step: qtyStep,
      defaultValue: qtyDef, unit: ir.capital.symbol, tier: "core",
    });
    globalComputed.push({ key: "capitalUsd", formula: `capitalQty * ${capPriceExpr}` });
  } else {
    const capDef = ir.capital.amount;
    const capStep = capDef % 500 === 0 ? 500 : capDef % 100 === 0 ? 100 : capDef % 50 === 0 ? 50 : Math.min(1, capDef);
    globalInputs.push({
      key: "capitalUsd", label: isVi ? "Tổng vốn ($)" : "Total Capital ($)",
      kind: "slider", min: capStep, max: Math.max(25_000, Math.ceil((capDef * 4) / capStep) * capStep),
      step: capStep, defaultValue: capDef, unit: "$", tier: "core",
    });
  }

  const shockMin = Math.round(clampNum(ir.shockRange.minPct, -90, -10));
  const shockMax = Math.round(clampNum(ir.shockRange.maxPct, 10, 300));
  globalInputs.push({
    key: "shockPct", label: isVi ? `Biến động giá ${primary.symbol} (%)` : `${primary.symbol} Price Shock (%)`,
    kind: "slider", min: shockMin, max: shockMax, step: 1, defaultValue: 0, unit: "%", tier: "core",
  });
  globalComputed.push(
    { key: "shockRatio", formula: "max(1 + shockPct / 100, 0.05)" },
    { key: "simPrice", formula: "spotPrice * shockRatio" },
  );

  const needsHorizon = sortedLegs.some(
    (l) => l.kind === "stake" || l.kind === "supply" || l.kind === "borrow" || l.kind === "clmm-lp",
  );
  if (needsHorizon) {
    const hDef = Math.round(clampNum(ir.horizonDays, 1, 365));
    globalInputs.push({
      key: "horizonDays", label: isVi ? "Kỳ hạn (ngày)" : "Horizon (days)",
      kind: "slider", min: 1, max: Math.max(180, Math.ceil(hDef * 2)), step: 1,
      defaultValue: hDef, unit: isVi ? "ngày" : "d", tier: "core",
    });
  } else {
    globalComputed.push({ key: "horizonDays", formula: String(Math.round(ir.horizonDays)) });
  }

  // Exact wallet weight conservation (N-1 sliders + 1 exact residual -> drag-to-0 prunes branch cleanly)
  const legBudgetVarById = new Map<string, string>();
  const walletTokenQtyExprById = new Map<string, string>();
  const legRetainedBudgetVarById = new Map<string, string>();
  if (walletLegs.length === 1) {
    legBudgetVarById.set(walletLegs[0].id, "capitalUsd");
    if (isTokenDenom) walletTokenQtyExprById.set(walletLegs[0].id, "capitalQty");
  } else if (walletLegs.length >= 2) {
    const prevEffKeys: string[] = [];
    for (let i = 0; i < walletLegs.length; i += 1) {
      const wLeg = walletLegs[i];
      const wDef = wLeg.funding.source === "wallet" ? wLeg.funding.weightPct : 0;
      const effKey = `effW_${wLeg.id}`;
      const budKey = `bud_${wLeg.id}`;
      if (i < walletLegs.length - 1) {
        const sliderKey = `w_${wLeg.id}`;
        globalInputs.push({
          key: sliderKey, kind: "slider", min: 0, max: 100, step: 0.01,
          label: isVi ? `Tỷ trọng ${legShortLabel(wLeg, true)} (%)` : `${legShortLabel(wLeg, false)} Weight (%)`,
          defaultValue: clampNum(wDef, 0, 100), unit: "%", tier: "core",
        });
        const remExpr = prevEffKeys.length === 0 ? "100" : `max(100 - (${prevEffKeys.join(" + ")}), 0)`;
        globalComputed.push({ key: effKey, formula: `clamp(${sliderKey}, 0, ${remExpr})` });
      } else {
        globalComputed.push({ key: effKey, formula: `max(100 - (${prevEffKeys.join(" + ")}), 0)` });
      }
      prevEffKeys.push(effKey);
      globalComputed.push({ key: budKey, formula: `capitalUsd * (${effKey} / 100)` });
      legBudgetVarById.set(wLeg.id, budKey);
      if (isTokenDenom) walletTokenQtyExprById.set(wLeg.id, `capitalQty * (${effKey} / 100)`);
    }
  }
  precomputeWalletDerivedBudgets({ sortedLegs, downstreamShareByLegId, legBudgetVarById, legRetainedBudgetVarById, globalComputed });

  const compiledById = new Map<string, CompiledLegFragment>();
  const fragments: CompiledLegFragment[] = [];

  for (const leg of sortedLegs) {
    const legComputedPrefix: GenUiComputedVar[] = [];
    if (leg.kind !== "borrow" && leg.kind !== "conditional-trigger" && leg.funding.source === "leg" && !legBudgetVarById.has(leg.id)) {
      const parentFrag = compiledById.get(leg.funding.legId);
      const parentCap = parentFrag?.initialCapitalVar ?? "capitalUsd";
      const shareFrac = shareFraction(leg.funding.sharePct);
      const budKey = `bud_${leg.id}`;
      legComputedPrefix.push({ key: budKey, formula: `${parentCap} * ${shareFrac}` });
      legBudgetVarById.set(leg.id, budKey);
    }
    if (leg.kind !== "borrow" && leg.kind !== "conditional-trigger" && !legRetainedBudgetVarById.has(leg.id)) {
      const grossBudget = legBudgetVarById.get(leg.id) ?? "capitalUsd";
      const dsShare = downstreamShareByLegId.get(leg.id) ?? 0;
      if (dsShare > 0) {
        const retFrac = retainedFraction(dsShare);
        const retKey = `ret_${leg.id}`;
        legComputedPrefix.push({ key: retKey, formula: retFrac === "0" ? "0" : `${grossBudget} * ${retFrac}` });
        legRetainedBudgetVarById.set(leg.id, retKey);
      } else {
        legRetainedBudgetVarById.set(leg.id, grossBudget);
      }
    }

    const legCtx: LegCompileContext = {
      ir,
      now,
      isVi,
      primary,
      evidence,
      resolveMint,
      poolBySymbol,
      totalEquityExpr: "capitalUsd",
      compiledById,
      legBudgetVarById,
      walletTokenQtyExprById,
      legRetainedBudgetVarById,
      hasWalletFanOut,
      repayTriggerByBorrowId,
      downstreamFundedByLegId,
      downstreamShareByLegId,
      shockRatioVar: "shockRatio",
      simPriceVar: "simPrice",
      horizonVar: "horizonDays",
    };

    const frag: CompiledLegFragment =
      leg.kind === "spot"
        ? compileSpotLeg(leg, legCtx)
        : leg.kind === "stake"
          ? compileStakeLeg(leg, legCtx)
          : leg.kind === "supply"
            ? compileSupplyLeg(leg, legCtx)
            : leg.kind === "borrow"
              ? compileBorrowLeg(leg, legCtx)
              : leg.kind === "clmm-lp"
                ? compileClmmLpLeg(leg, legCtx)
                : leg.kind === "dca"
                  ? compileDcaLeg(leg, legCtx)
                  : leg.kind === "reserve"
                    ? compileReserveLeg(leg, legCtx)
                    : compileConditionalTriggerLeg(leg, legCtx);

    if (legComputedPrefix.length > 0) {
      frag.computed = [...legComputedPrefix, ...frag.computed];
    }
    compiledById.set(leg.id, frag);
    fragments.push(frag);
  }

  // Merge inputs with strict <= 12 cap
  const mergedInputs: GenUiInputSpec[] = [];
  const frozenInputs: GenUiComputedVar[] = [];
  const seenIn = new Set<string>();
  const pushIn = (inp: GenUiInputSpec) => {
    if (seenIn.has(inp.key)) return;
    seenIn.add(inp.key);
    if (mergedInputs.length < 12) mergedInputs.push(inp);
    else frozenInputs.push({ key: inp.key, formula: String(inp.defaultValue) });
  };
  for (const inp of globalInputs) pushIn(inp);
  for (const f of fragments) for (const inp of f.inputs) if (inp.tier !== "advanced") pushIn(inp);
  for (const f of fragments) for (const inp of f.inputs) if (inp.tier === "advanced") pushIn(inp);

  // Merge computed vars in topological order (<= 60)
  const mergedComputed: GenUiComputedVar[] = [...frozenInputs, ...globalComputed];
  const seenComp = new Set(mergedComputed.map((c) => c.key));
  for (const f of fragments) {
    for (const c of f.computed) {
      if (!seenComp.has(c.key)) {
        seenComp.add(c.key);
        mergedComputed.push(c);
      }
    }
  }

  // Zero Double-Count Equity Identity: NetEquity = Sum(Assets) - Sum(Debts)
  const assetVars = fragments.map((f) => f.assetValueVar).filter((v): v is string => Boolean(v));
  const debtVars = fragments.map((f) => f.debtValueVar).filter((v): v is string => Boolean(v));
  const ilKeys = fragments.map((f) => f.ilUsdVar).filter((v): v is string => Boolean(v));

  mergedComputed.push(
    { key: "totalAssetsUsd", formula: assetVars.length > 0 ? assetVars.join(" + ") : "capitalUsd" },
    { key: "totalDebtUsd", formula: debtVars.length > 0 ? debtVars.join(" + ") : "0" },
    { key: "netEquityUsd", formula: "totalAssetsUsd - totalDebtUsd" },
    { key: "netPnlUsd", formula: "netEquityUsd - capitalUsd" },
    { key: "netRoiPct", formula: "pct(netPnlUsd, max(capitalUsd, 0.0001))" },
    { key: "hodlPnlUsd", formula: "capitalUsd * (shockRatio - 1)" },
  );

  // Protocol & Economic Invariant Pass (same-protocol same-asset conflict & negative carry)
  const econ = runEconomicInvariantGuard({ ir, isVi, legBudgetVarById });
  for (const c of econ.extraComputed) {
    if (!seenComp.has(c.key)) {
      seenComp.add(c.key);
      mergedComputed.push(c);
    }
  }

  const widgets = buildStrategyWidgets({
    ir,
    targetLocale: effectiveLocale,
    primary,
    evidence,
    sortedLegs,
    fragments,
    mergedInputs,
    economicAlerts: econ.alerts,
    shockMin,
    shockMax,
  });

  const rawSteps: GenUiExecutionStepSpec[] = [];
  const rawEdges: GenUiExecutionEdgeSpec[] = [];
  const rawContracts: Record<string, StepIOContract> = {};
  for (const f of fragments) {
    for (const s of f.executionSteps) rawSteps.push(s);
    for (const e of f.executionEdges) rawEdges.push(e);
    if (f.stepContracts) Object.assign(rawContracts, f.stepContracts);
  }
  const lowered = lowerExecutionPlan({
    ir, isVi, steps: rawSteps, edges: rawEdges, contracts: rawContracts,
    totalEquityExpr: "capitalUsd", hasWalletFanOut, resolveMint,
    walletTokenQtyExprById,
  });
  const auditOnly = ir.mode === "token-audit" && poolBySymbol.get(primary.symbol.toUpperCase())?.baseMint !== primary.mint;
  const lpIds = new Set(sortedLegs.filter(l => l.kind === "clmm-lp").map(l => l.id));
  // An LP exit has two independent balances. A downstream scalar USD budget
  // cannot specify which of those balances pays for another leg.
  const spendsLp = sortedLegs.some(l => "funding" in l && l.funding.source === "leg" && lpIds.has(l.funding.legId));
  const { executionSteps, executionEdges } = auditOnly || spendsLp
    ? { executionSteps: [], executionEdges: [] }
    : finalizeExecutionStepsAndEdges(lowered.steps, lowered.edges);
  const markets = [primary.pool, ...evidence.pools];
  const planStableMints = new Set<string>();
  if (mark?.mint && USD_PEGGED_MINTS.has(mark.mint)) planStableMints.add(mark.mint);
  for (const s of executionSteps) {
    if (s.inputMint && USD_PEGGED_MINTS.has(s.inputMint)) planStableMints.add(s.inputMint);
    if (s.outputMint && USD_PEGGED_MINTS.has(s.outputMint)) planStableMints.add(s.outputMint);
    if (s.secondaryInputMint && USD_PEGGED_MINTS.has(s.secondaryInputMint)) planStableMints.add(s.secondaryInputMint);
  }
  const execAddrs = new Set<string>(
    [primary.pool?.address, ...executionSteps.map(s => s.poolAddress)].filter((a): a is string => Boolean(a)),
  );
  for (const p of stableMarkPools) {
    if (!execAddrs.has(p.address)) continue;
    if (USD_PEGGED_MINTS.has(p.baseMint)) planStableMints.add(p.baseMint);
    if (USD_PEGGED_MINTS.has(p.quoteMint)) planStableMints.add(p.quoteMint);
  }
  let projectionOnly: ProjectionReason | undefined;
  if (auditOnly || executionSteps.some(hasMissingRequiredStepMint)) projectionOnly = "identity";
  else if ((mark && (!isWithinStablePeg(mark.usd) || mark.conflict)) || hasStablePegIssue(planStableMints, stableMarkPools)) projectionOnly = "funding";
  else if (spendsLp) projectionOnly = "lp-output";
  else if (executionSteps.length !== lowered.steps.length || executionEdges.length !== lowered.edges.length) projectionOnly = "coverage";
  else if (sortedLegs.some(l => l.kind === "borrow" && (l.loopIterations ?? 1) > 1)) projectionOnly = "loop";
  else if (executionSteps.some(s => s.action === "withdraw" && ["orca", "raydium", "meteora"].includes(s.protocol))) projectionOnly = "lp-output";
  else if (sortedLegs.some(l => l.kind === "clmm-lp" && l.dex === "model") ||
    executionSteps.some(s => s.action === "lp" && !markets.some(pool =>
      pool && s.poolAddress === pool.address && s.protocol === clmmVenue(pool.dexId) && verifiedClmm(pool, s.inputMint, s.secondaryInputMint)))) {
    projectionOnly = "venue";
  }
  const compactedComputed = compactComputedVarsToLimit({
    computed: mergedComputed, widgets, executionSteps, executionEdges,
    mandatoryKeys: ["capitalUsd", "totalAssetsUsd", "totalDebtUsd", "netEquityUsd", "netPnlUsd", "netRoiPct", "hodlPnlUsd", ...ilKeys],
    limit: 60,
  });

  const { title, badge, edgeLabel } = buildDefaultTitle(ir, primary.symbol, effectiveLocale);
  const rawSpec: GenUiAppSpec = {
    version: "1.0",
    ...(projectionOnly ? { projectionOnly } : {}),
    badge,
    ...(mark ? { notes: stableMarkText(mark, isVi) } : {}),
    subtitle: (isVi
      ? `Biên dịch định lượng từ ${ir.legs.length} khối chiến lược · Giá ${primary.symbol} tại thời điểm tính`
      : `Compiled from ${ir.legs.length} typed strategy block(s) · ${primary.symbol} price snapshot`) + (mark ? " · " + stableMarkText(mark, isVi) : ""),
    swapTargetSymbol: primary.symbol,
    ...(primary.poolAddress ? { swapTargetPoolAddress: primary.poolAddress } : {}),
    evaluatedSpotPriceUsd: primary.priceUsd,
    evaluatedSpotSymbol: primary.symbol,
    ...(primary.mint ? { evaluatedSpotMint: primary.mint } : {}),
    inputs: mergedInputs, computed: compactedComputed, widgets, executionSteps, executionEdges,
    strategySource: buildStrategySourceSnapshot({ ir, compiledLocale: effectiveLocale, evidence, primary }),
  };

  rawSpec.strategySource!.executionBinding = executionBinding(rawSpec);
  const spec = attachAstPhysicsAudit(rawSpec, primary.pool, { ilKeys, softWarnings: econ.softWarnings });
  const replySummary = buildAstGroundedReplySummary(ir, spec, primary, econ.findings, effectiveLocale);

  return { spec, primary, title, edgeLabel, replySummary, economicFindings: econ.findings };
}
