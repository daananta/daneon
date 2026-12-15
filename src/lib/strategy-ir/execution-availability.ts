import Decimal from "decimal.js";
import { replayBindingIssue } from "../genui/replay-binding";
import { verifiedClmm } from "../market-risk/pool-fees";
import type { GatheredEvidence } from "../genui/types";
import { plannerBuyQuote } from "../ticket-quote";
import { getVerifiedPlanClockSkew } from "../clock-skew";
import { fresh, MARKET } from "../market-risk/policy";
import { isWithinStablePeg, KNOWN_SYMBOL_MINTS, USD_PEGGED_MINTS, USDC_MINT } from "../solana-assets";
import type { SolanaPool } from "../types";
import type { GenUiAppSpec, GenUiExecutionEdgeSpec, GenUiExecutionStepSpec } from "../genui-engine";

export const projectionReasons = ["legacy", "coverage", "loop", "lp-output", "venue", "identity", "funding", "stale"] as const;
export type ProjectionReason = typeof projectionReasons[number];

const notes: Record<ProjectionReason, [string, string]> = {
  legacy: ["Bảng cũ chưa có bằng chứng cho từng bước. Hãy tạo lại kế hoạch.", "This saved plan predates step checks. Create a new plan."],
  coverage: ["Không biểu diễn được đầy đủ các bước và nguồn vốn.", "The full set of steps and funding links cannot be represented."],
  loop: ["Chưa có các bước vay, đổi và thế chấp lại cho từng vòng.", "Borrow, swap and redeposit instructions are missing for individual loops."],
  "lp-output": ["Rút LP trả về hai token. Chưa xác định lượng từng token cho bước sau.", "LP withdrawals return two tokens. Downstream quantities are unconfirmed."],
  venue: ["Mô hình V3 giả định. Chưa xác minh được chương trình và cặp mint của pool.", "Hypothetical V3 model. Pool program and mint pair unconfirmed."],
  identity: ["Chưa xác minh được danh tính token cho lệnh.", "Token identity is unconfirmed for this order."],
  stale: ["Giá dùng trong kế hoạch đã hết hạn hoặc sai thời điểm. Hãy cập nhật dữ liệu.", "A market observation is expired or misdated. Refresh the plan."],
  funding: ["Chưa xác nhận đủ tài sản cho từng bước.", "Funding is unconfirmed for one or more steps."],
};

export function projectionNotice(reason: ProjectionReason, isVi: boolean) {
  return (isVi ? "Chỉ mô phỏng · " : "Analysis only · ") + notes[reason][isVi ? 0 : 1];
}

export function completeGraph(steps: GenUiExecutionStepSpec[], edges: GenUiExecutionEdgeSpec[],
  maxSteps = 16, maxEdges = 32) {
  if (steps.length > maxSteps || edges.length > maxEdges) return false;
  const edgeIds = edges.flatMap(e => e.id ? [e.id] : []);
  if (new Set(edgeIds).size !== edgeIds.length) return false;
  const ids = new Set(steps.map(s => s.id));
  return ids.size === steps.length && !ids.has("wallet_root") && steps.every(s =>
    (s.dependsOnStepIds?.length ?? 0) <= 6 &&
    [s.dependsOnStepId, s.feedsLpStepId, s.repayTargetStepId, ...s.dependsOnStepIds ?? []].every(id =>
      id === undefined || (ids.has(id) && id !== s.id))) &&
    edges.every(e => (e.from === "wallet_root" || ids.has(e.from)) && ids.has(e.to));
}

const VALID_STEP_MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function isValidStepMint(mint: unknown): mint is string {
  return typeof mint === "string" && VALID_STEP_MINT_RE.test(mint.trim());
}

/** Reject executable v2 steps that spend or receive a token with missing/unresolved mint identity. */
export function hasMissingRequiredStepMint(step: GenUiExecutionStepSpec): boolean {
  const hasIn = isValidStepMint(step.inputMint);
  const hasOut = isValidStepMint(step.outputMint);
  const hasSec = isValidStepMint(step.secondaryInputMint);
  if (step.action === "swap" || step.action === "stake" || step.action === "borrow") {
    return !hasIn || !hasOut;
  }
  if (step.action === "lp") {
    return !hasIn || !hasSec;
  }
  if (step.action === "withdraw") {
    if (["orca", "raydium", "meteora"].includes(step.protocol) && step.secondaryInputSymbol) {
      return !hasIn || !hasOut || !hasSec;
    }
    return !hasIn || !hasOut;
  }
  if (step.action === "supply" || step.action === "repay" || step.action === "hold") {
    return !hasIn;
  }
  if (step.action === "audit") {
    return !hasOut;
  }
  return false;
}

/** Detect any out-of-band [0.995, 1.005] USD-pegged stable price or conflicting cross-pool marks. */
export function hasStablePegIssue(stableMints: Iterable<string>, pools: Iterable<SolanaPool>): boolean {
  const targetMints = new Set<string>();
  for (const m of stableMints) {
    if (USD_PEGGED_MINTS.has(m)) targetMints.add(m);
  }
  if (!targetMints.size) return false;
  const observedByMint = new Map<string, number[]>();
  for (const pool of pools) {
    if (!pool || !pool.address || pool.suspiciousFlags?.length || pool.baseMint === pool.quoteMint) continue;
    if (targetMints.has(pool.baseMint)) {
      if (!isWithinStablePeg(pool.priceUsd)) return true;
      const list = observedByMint.get(pool.baseMint) ?? [];
      list.push(pool.priceUsd);
      observedByMint.set(pool.baseMint, list);
    }
    if (targetMints.has(pool.quoteMint) && pool.quotePriceUsd !== undefined) {
      if (!isWithinStablePeg(pool.quotePriceUsd)) return true;
      const list = observedByMint.get(pool.quoteMint) ?? [];
      list.push(pool.quotePriceUsd);
      observedByMint.set(pool.quoteMint, list);
    }
  }
  for (const prices of observedByMint.values()) {
    if (prices.length >= 2) {
      const min = Math.min(...prices);
      const max = Math.max(...prices);
      if (new Decimal(max).minus(min).gt("0.005")) return true;
    }
  }
  return false;
}

function collectStableMintsForSpec(spec: GenUiAppSpec, pools: Iterable<SolanaPool>): Set<string> {
  const mints = new Set<string>();
  const capSym = (spec.strategySource?.ir as { capital?: { symbol?: unknown } } | undefined)?.capital?.symbol;
  if (typeof capSym === "string") {
    const upper = capSym.trim().toUpperCase();
    const capMint = upper === "USD" ? USDC_MINT : KNOWN_SYMBOL_MINTS[upper];
    if (capMint && USD_PEGGED_MINTS.has(capMint)) mints.add(capMint);
  }
  const steps = Array.isArray(spec.executionSteps) ? spec.executionSteps : [];
  const stepAddrs = new Set<string>();
  if (spec.swapTargetPoolAddress) stepAddrs.add(spec.swapTargetPoolAddress);
  const primaryPool = spec.strategySource?.market?.primaryPool as Partial<SolanaPool> | undefined;
  const primaryAddr = primaryPool?.address;
  if (primaryAddr) stepAddrs.add(primaryAddr);
  for (const s of steps) {
    if (s.inputMint && USD_PEGGED_MINTS.has(s.inputMint)) mints.add(s.inputMint);
    if (s.outputMint && USD_PEGGED_MINTS.has(s.outputMint)) mints.add(s.outputMint);
    if (s.secondaryInputMint && USD_PEGGED_MINTS.has(s.secondaryInputMint)) mints.add(s.secondaryInputMint);
    if (s.poolAddress) stepAddrs.add(s.poolAddress);
  }
  for (const p of pools) {
    if (!p?.address || !stepAddrs.has(p.address)) continue;
    if (USD_PEGGED_MINTS.has(p.baseMint)) mints.add(p.baseMint);
    if (USD_PEGGED_MINTS.has(p.quoteMint)) mints.add(p.quoteMint);
  }
  return mints;
}

function isPlainRecord(raw: unknown): raw is Record<string, unknown> {
  return !!raw && typeof raw === "object" && !Array.isArray(raw);
}

function hasValidStrategySource(source: unknown): source is NonNullable<GenUiAppSpec["strategySource"]> {
  return isPlainRecord(source) && isPlainRecord(source.ir) && isPlainRecord(source.market) &&
    Array.isArray(source.market.pools);
}

function marketFields(raw: unknown) {
  if (!raw || typeof raw !== "object") return null;
  const p = raw as Partial<SolanaPool>;
  return [p.address, p.dexId, p.baseMint, p.quoteMint, p.baseSymbol, p.quoteSymbol, p.priceUsd, p.quotePriceUsd,
    p.reserveUsd, p.volume24hUsd, p.feeTierBps, p.estimatedBaseApr, p.observation, p.clmmObservation, p.feeObservation];
}

function jupiterQuoteFields(raw: unknown) {
  if (!isPlainRecord(raw)) return null;
  const route = Array.isArray(raw.routePlan)
    ? raw.routePlan.map(hop => isPlainRecord(hop)
        ? [hop.dexLabel, hop.ammKey, hop.inputMint, hop.outputMint, hop.percent, hop.inAmount, hop.outAmount]
        : null)
    : null;
  return [
    raw.network, raw.source, raw.inputMint, raw.outputMint, raw.inputDecimals, raw.outputDecimals,
    raw.inAmount, raw.outAmount, raw.otherAmountThreshold, raw.inAmountUi, raw.outAmountUi, raw.minOutAmountUi,
    raw.amountUsd, raw.swapUsdValue, raw.effectivePriceUsd, raw.priceImpactPct, raw.jupiterPriceImpactPct,
    raw.slippageBps, raw.contextSlot, raw.observedAt, route,
  ];
}

function jupiterBindingFields(raw: unknown) {
  if (!isPlainRecord(raw)) return null;
  return [
    raw.fetchedAt,
    jupiterQuoteFields(raw.quote),
    jupiterQuoteFields(raw.solFallbackQuote),
  ];
}

function jupiterByMintBindingFields(raw: unknown) {
  if (!isPlainRecord(raw)) return null;
  return Object.keys(raw)
    .sort()
    .map(mint => [mint, jupiterBindingFields(raw[mint])]);
}

function riskBindingFields(raw: unknown) {
  if (!isPlainRecord(raw)) return null;
  const cg = isPlainRecord(raw.coingecko) ? raw.coingecko : null;
  const oc = isPlainRecord(raw.onChain) ? raw.onChain : null;
  return [
    raw.mint, raw.poolAddress, raw.riskScore, raw.verdict, raw.fetchedAt,
    cg ? [cg.mint, cg.poolAddress, cg.symbol, cg.isHoneypot, cg.mintAuthority, cg.freezeAuthority, cg.verdict] : null,
    oc ? [
      oc.ok, oc.mint, oc.tokenProgram, oc.programOwner, oc.decimals, oc.rawSupply, oc.isInitialized,
      oc.mintAuthority, oc.freezeAuthority, oc.permanentDelegate, oc.transferFeeBps, oc.transferFeeBasisPoints,
      oc.mintCloseAuthority, oc.extensions, oc.slot, oc.fetchedAt,
    ] : null,
  ];
}

function multiPoolCandidateBindingFields(raw: unknown) {
  if (!isPlainRecord(raw)) return null;
  return [
    marketFields(raw.pool), raw.category, raw.sigmaAnnualPct, raw.maxDrawdown90dPct,
    raw.smoothAprWidePct, raw.smoothAprMidPct, raw.smoothAprTightPct, raw.kaminoVaultApyPct,
  ];
}

function multiPoolScanBindingFields(raw: unknown) {
  if (!isPlainRecord(raw)) return null;
  return [
    multiPoolCandidateBindingFields(raw.primaryCrypto),
    multiPoolCandidateBindingFields(raw.secondaryCrypto),
    multiPoolCandidateBindingFields(raw.goldRwa),
    multiPoolCandidateBindingFields(raw.equityRwa),
    raw.jupiterSlippagePct,
    raw.ohlcvSource,
  ];
}

function extractMultiPoolScanPools(raw: unknown): SolanaPool[] {
  if (!isPlainRecord(raw)) return [];
  const out: SolanaPool[] = [];
  for (const key of ["primaryCrypto", "secondaryCrypto", "goldRwa", "equityRwa"] as const) {
    const candidate = raw[key];
    if (!isPlainRecord(candidate) || !isPlainRecord(candidate.pool)) continue;
    const p = candidate.pool as Partial<SolanaPool>;
    if (typeof p.dexId === "string" && typeof p.address === "string") {
      out.push(p as SolanaPool);
    }
  }
  return out;
}

function effectivePlanNow(spec: GenUiAppSpec | undefined, now?: number): number {
  if (now !== undefined) return now;
  const binding = spec?.strategySource?.executionBinding ?? spec?.walletExecution?.binding;
  return Date.now() + getVerifiedPlanClockSkew(binding);
}

/** Detect damaged snapshots, including a changed formula behind a step. This is not a signature.
 * Presentation labels and current slider positions are deliberately excluded. */
export function executionBinding(spec: GenUiAppSpec) {
  const market = spec?.strategySource?.market;
  const marketPools = Array.isArray(market?.pools) ? market.pools.map(marketFields) : undefined;
  const inputs = Array.isArray(spec?.inputs) ? spec.inputs : [];
  const computed = Array.isArray(spec?.computed) ? spec.computed : [];
  const executionSteps = Array.isArray(spec?.executionSteps) ? spec.executionSteps : [];
  const executionEdges = Array.isArray(spec?.executionEdges) ? spec.executionEdges : [];
  return JSON.stringify([...(spec?.walletExecution ? [spec.walletExecution.observedAt] : []),
    spec?.projectionOnly, spec?.evaluatedSpotMint, spec?.evaluatedSpotSymbol,
    spec?.evaluatedSpotPriceUsd, spec?.swapTargetPoolAddress, spec?.swapTargetSymbol,
    spec?.strategySource?.ir, marketFields(market?.primaryPool), marketPools,
    jupiterBindingFields(market?.jupiter),
    jupiterByMintBindingFields((market as Record<string, unknown> | undefined)?.jupiterByMint),
    riskBindingFields(market?.risk),
    multiPoolScanBindingFields(market?.multiPoolScan),
    inputs.map(i => [i.key, i.kind, i.min, i.max, i.step, i.defaultValue]),
    computed.map(c => [c.key, c.formula]),
    executionSteps.map(s => [s.id, s.action, s.protocol, s.inputMint, s.secondaryInputMint,
      s.outputMint, s.poolAddress, s.amountFormula, s.tokenAmountFormula, s.collateralAmountFormula,
      s.dependsOnStepId, s.dependsOnStepIds, s.fundingSource, s.conditionFormula, s.feedsLpStepId,
      s.repayTargetStepId,
      s.inputSymbol, s.secondaryInputSymbol, s.outputSymbol, s.tokenAmountUnit, s.branchGroup,
      s.collateralSymbol, s.rangeLowFormula, s.rangeHighFormula, s.loopIterations,
      s.fundedByPriorSell, s.slippageBps, s.deepLinkUrl]),
    executionEdges.map(e => [e.from, e.to, e.kind, e.amountFormula, e.sharePctFormula])]);
}

/** A stored snapshot may support inspection even after its prices expire. */
export function capturedMarket(spec: GenUiAppSpec): SolanaPool | null {
  const raw = spec.strategySource?.market?.primaryPool;
  if (!raw || typeof raw !== "object") return null;
  const p = raw as Partial<SolanaPool>;
  if (!p.address || !p.baseMint || !p.quoteMint || p.baseMint === p.quoteMint ||
      p.baseMint !== spec.evaluatedSpotMint || p.baseSymbol !== spec.evaluatedSpotSymbol ||
      (spec.swapTargetPoolAddress && p.address !== spec.swapTargetPoolAddress) ||
      p.priceUsd !== spec.evaluatedSpotPriceUsd || !p.priceUsd || !Number.isFinite(p.priceUsd) || p.priceUsd <= 0 ||
      !Number.isFinite(p.reserveUsd) || typeof p.baseSymbol !== "string" || typeof p.quoteSymbol !== "string" ||
      typeof p.name !== "string" || typeof p.address !== "string" || typeof p.quoteMint !== "string" ||
      typeof p.dexId !== "string" || typeof p.dexName !== "string" || p.suspiciousFlags?.length) return null;
  return p as SolanaPool;
}

export function matchesCapturedMarket(spec: GenUiAppSpec, pool: SolanaPool | null) {
  const saved = capturedMarket(spec);
  return !!saved && !!pool && !pool.suspiciousFlags?.length && saved.address === pool.address &&
    saved.baseMint === pool.baseMint && saved.quoteMint === pool.quoteMint && saved.dexId === pool.dexId &&
    pool.baseSymbol === saved.baseSymbol && pool.quoteSymbol === saved.quoteSymbol;
}

/** Recheck at the point of use, including specs recovered from local storage. */
export function projectionReason(spec: GenUiAppSpec, now?: number): ProjectionReason | undefined {
  const effectiveNow = effectivePlanNow(spec, now);
  if (!isPlainRecord(spec) || !Array.isArray(spec.inputs) || !Array.isArray(spec.widgets)) return "coverage";
  if (spec.projectionOnly) return spec.projectionOnly;
  if (spec.strategySource && spec.strategySource.planVersion !== 2) return "legacy";
  const steps = Array.isArray(spec.executionSteps) ? spec.executionSteps : [];
  const edges = Array.isArray(spec.executionEdges) ? spec.executionEdges : [];
  if (!completeGraph(steps, edges)) return "coverage";
  if (spec.walletExecution || steps.some(s => s.id.startsWith("step_rebal_")) ||
      spec.widgets.some(w => w?.type === "holdings-audit")) {
    const snapshot = spec.walletExecution;
    if (!snapshot) return "legacy";
    if (!spec.mathAudit?.verified || snapshot.binding !== executionBinding(spec) || !steps.length) return "coverage";
    if (!fresh(snapshot.observedAt, effectiveNow)) return "stale";
  }
  if (spec.strategySource) {
    const source = spec.strategySource;
    if (!hasValidStrategySource(source)) return "coverage";
    if (!spec.mathAudit?.verified || source.executionBinding !== executionBinding(spec)) return "coverage";
    if (!capturedMarket(spec)) return "identity";
    if (steps.some(hasMissingRequiredStepMint)) return "identity";
    const pools = [source.market.primaryPool, ...source.market.pools].filter((p): p is SolanaPool =>
      !!p && typeof p === "object" && "dexId" in p && typeof p.dexId === "string");
    const scanPools = extractMultiPoolScanPools(source.market.multiPoolScan);
    if (hasStablePegIssue(collectStableMintsForSpec(spec, [...pools, ...scanPools]), [...pools, ...scanPools])) return "funding";
    if (steps.some(s => s.action === "lp" && !pools.some(p => p.address === s.poolAddress &&
        p.clmmObservation?.venue === s.protocol && verifiedClmm(p, s.inputMint, s.secondaryInputMint)))) return "venue";
    const mints = new Set(steps.flatMap(s => [s.inputMint, s.outputMint, s.secondaryInputMint]).filter(Boolean));
    if (pools.some(p => (p === source.market.primaryPool || mints.has(p.baseMint) || steps.some(s => s.poolAddress === p.address)) &&
        (!p.observation || !fresh(p.observation.observedAt, effectiveNow) ||
          (p.clmmObservation && !fresh(p.clmmObservation.observedAt, effectiveNow))))) return "stale";
    if (scanPools.some(p => !p.observation || !fresh(p.observation.observedAt, effectiveNow) ||
        (p.clmmObservation && !fresh(p.clmmObservation.observedAt, effectiveNow)))) return "stale";
  }
  if (steps.some(s => (s.loopIterations ?? 1) > 1) || edges.some(e => e.kind === "loop-back")) return "loop";
  if (steps.some(s => s.action === "withdraw" && ["orca", "raydium", "meteora"].includes(s.protocol))) return "lp-output";
}

/** The same evidence must still describe this trade when leaving the analysis tab. */
export function tokenAuditIssue(pool: SolanaPool | null, capital: unknown,
  market: { risk?: unknown; jupiter?: unknown }, now = Date.now()): ProjectionReason | undefined {
  const c = capital as { symbol?: unknown; amount?: unknown } | null;
  if (typeof c?.symbol !== "string" || c.symbol.toUpperCase() !== "USDC" ||
      typeof c.amount !== "number" || !Number.isFinite(c.amount) || c.amount <= 0) return "funding";
  const risk = market.risk as GatheredEvidence["risk"];
  if (!pool?.baseMint || !pool.address || risk?.mint !== pool.baseMint || risk.poolAddress !== pool.address ||
      (risk.coingecko?.mint != null && risk.coingecko.mint !== pool.baseMint) ||
      (risk.coingecko?.poolAddress != null && risk.coingecko.poolAddress !== pool.address) ||
      risk.onChain?.ok !== true || risk.onChain.isInitialized !== true || risk.onChain.mint !== risk.mint ||
      typeof risk.onChain.decimals !== "number" || !Number.isInteger(risk.onChain.decimals) ||
      risk.onChain.decimals < 0 || risk.onChain.decimals > 18 ||
      (risk.onChain.mintAuthority !== undefined && risk.onChain.mintAuthority !== null && typeof risk.onChain.mintAuthority !== "string") ||
      (risk.onChain.freezeAuthority !== undefined && risk.onChain.freezeAuthority !== null && typeof risk.onChain.freezeAuthority !== "string")) return "identity";
  const entry = plannerBuyQuote(market.jupiter as GatheredEvidence["jupiter"], pool.baseMint, c.amount, now);
  if (!entry || !fresh(Date.parse(risk.onChain.fetchedAt), now) ||
      !pool.observation || !fresh(pool.observation.observedAt, now)) return "stale";
  if (risk.onChain.decimals !== entry.outputDecimals) return "identity";
}

export function executionIssue(
  spec: GenUiAppSpec | undefined,
  pool: SolanaPool | null,
  now?: number,
  options?: { walletReadOnly?: boolean; pools?: SolanaPool[] },
): ProjectionReason | undefined {
  if (!spec) return "legacy";
  const effectiveNow = effectivePlanNow(spec, now);
  const reason = projectionReason(spec, effectiveNow);
  const source = spec.strategySource;
  if (reason) {
    if (reason === "coverage" && source?.ir?.mode === "token-audit" &&
        tokenAuditIssue(pool, source.ir.capital, source.market, effectiveNow) === "identity") {
      return "identity";
    }
    return reason;
  }
  if (replayBindingIssue(spec)) return "coverage";
  if (spec.walletExecution && options?.walletReadOnly) return "funding";
  if (spec.walletExecution && (!pool || pool.suspiciousFlags?.length || pool.address !== spec.swapTargetPoolAddress ||
      pool.baseMint !== spec.evaluatedSpotMint || pool.baseSymbol !== spec.evaluatedSpotSymbol)) return "identity";
  // Re-verify live USD-pegged stable marks at point of use (both primary and execution pools).
  const liveStepAddrs = new Set<string>(
    [
      pool?.address,
      spec.swapTargetPoolAddress,
      (source?.market?.primaryPool as Partial<SolanaPool> | undefined)?.address,
      ...(spec.executionSteps ?? []).map(s => s.poolAddress),
    ].filter((addr): addr is string => Boolean(addr)),
  );
  const livePools: SolanaPool[] = [];
  if (pool) livePools.push(pool);
  if (options?.pools?.length) {
    for (const p of options.pools) {
      if (p?.address && liveStepAddrs.has(p.address) && p !== pool) livePools.push(p);
    }
  }
  const liveStableMints = collectStableMintsForSpec(spec, livePools);
  if (pool) {
    if (USD_PEGGED_MINTS.has(pool.baseMint)) liveStableMints.add(pool.baseMint);
    if (USD_PEGGED_MINTS.has(pool.quoteMint)) liveStableMints.add(pool.quoteMint);
  }
  if (hasStablePegIssue(liveStableMints, livePools)) return "funding";
  if (!source) return spec.walletExecution ? undefined : "legacy";
  if (!matchesCapturedMarket(spec, pool)) return "identity";
  if (source.ir.mode === "token-audit") return tokenAuditIssue(pool, source.ir.capital, source.market, effectiveNow);
}

/** Earliest client wall-clock timestamp (ms) when a currently valid plan's evidence expires. */
export function planExpiryAtClientMs(spec: GenUiAppSpec | undefined): number | null {
  if (!spec) return null;
  let earliestServerExpiry = Infinity;
  const consider = (observedAt: number | null | undefined, ttlMs: number) => {
    if (typeof observedAt === "number" && Number.isFinite(observedAt) && observedAt > 0) {
      const exp = observedAt + ttlMs;
      if (exp < earliestServerExpiry) earliestServerExpiry = exp;
    }
  };
  if (spec.walletExecution) {
    consider(spec.walletExecution.observedAt, MARKET.maxAgeMs);
  }
  const source = spec.strategySource;
  if (source && hasValidStrategySource(source)) {
    const steps = Array.isArray(spec.executionSteps) ? spec.executionSteps : [];
    const mints = new Set(steps.flatMap(s => [s.inputMint, s.outputMint, s.secondaryInputMint]).filter(Boolean));
    const pools = [source.market.primaryPool, ...source.market.pools].filter((p): p is SolanaPool =>
      !!p && typeof p === "object" && "dexId" in p && typeof p.dexId === "string");
    for (const p of pools) {
      if (p === source.market.primaryPool || mints.has(p.baseMint) || steps.some(s => s.poolAddress === p.address)) {
        consider(p.observation?.observedAt, MARKET.maxAgeMs);
        consider(p.clmmObservation?.observedAt, MARKET.maxAgeMs);
      }
    }
    for (const p of extractMultiPoolScanPools(source.market.multiPoolScan)) {
      consider(p.observation?.observedAt, MARKET.maxAgeMs);
      consider(p.clmmObservation?.observedAt, MARKET.maxAgeMs);
    }
    if (source.ir.mode === "token-audit") {
      const risk = source.market.risk as GatheredEvidence["risk"];
      const riskAt = risk?.onChain?.fetchedAt ? Date.parse(risk.onChain.fetchedAt) : NaN;
      consider(riskAt, MARKET.maxAgeMs);
      const jup = source.market.jupiter as GatheredEvidence["jupiter"];
      consider(jup?.quote?.observedAt, 29_999);
    }
  }
  if (!Number.isFinite(earliestServerExpiry)) return null;
  const binding = spec.strategySource?.executionBinding ?? spec.walletExecution?.binding;
  return earliestServerExpiry - getVerifiedPlanClockSkew(binding);
}
