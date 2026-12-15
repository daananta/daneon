import { replayBindingIssue } from "../genui/replay-binding";
import { verifiedClmm } from "../market-risk/pool-fees";
import type { GatheredEvidence } from "../genui/types";
import { plannerBuyQuote } from "../ticket-quote";
import { fresh } from "../market-risk/policy";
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
export function projectionReason(spec: GenUiAppSpec, now = Date.now()): ProjectionReason | undefined {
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
    if (!fresh(snapshot.observedAt, now)) return "stale";
  }
  if (spec.strategySource) {
    const source = spec.strategySource;
    if (!hasValidStrategySource(source)) return "coverage";
    if (!spec.mathAudit?.verified || source.executionBinding !== executionBinding(spec)) return "coverage";
    if (!capturedMarket(spec)) return "identity";
    const pools = [source.market.primaryPool, ...source.market.pools].filter((p): p is SolanaPool =>
      !!p && typeof p === "object" && "dexId" in p && typeof p.dexId === "string");
    if (steps.some(s => s.action === "lp" && !pools.some(p => p.address === s.poolAddress &&
        p.clmmObservation?.venue === s.protocol && verifiedClmm(p, s.inputMint, s.secondaryInputMint)))) return "venue";
    const mints = new Set(steps.flatMap(s => [s.inputMint, s.outputMint, s.secondaryInputMint]).filter(Boolean));
    if (pools.some(p => (p === source.market.primaryPool || mints.has(p.baseMint) || steps.some(s => s.poolAddress === p.address)) &&
        (!p.observation || !fresh(p.observation.observedAt, now) ||
          (p.clmmObservation && !fresh(p.clmmObservation.observedAt, now))))) return "stale";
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
      risk.onChain?.ok !== true || risk.onChain.isInitialized !== true || risk.onChain.mint !== risk.mint) return "identity";
  const entry = plannerBuyQuote(market.jupiter as GatheredEvidence["jupiter"], pool.baseMint, c.amount, now);
  if (!entry || !fresh(Date.parse(risk.onChain.fetchedAt), now) ||
      !pool.observation || !fresh(pool.observation.observedAt, now)) return "stale";
  if (risk.onChain.decimals !== entry.outputDecimals) return "identity";
}

export function executionIssue(spec: GenUiAppSpec | undefined, pool: SolanaPool | null,
  now = Date.now()): ProjectionReason | undefined {
  if (!spec) return "legacy";
  const reason = projectionReason(spec, now);
  const source = spec.strategySource;
  if (reason) return reason;
  if (replayBindingIssue(spec)) return "coverage";
  if (spec.walletExecution && (!pool || pool.suspiciousFlags?.length || pool.address !== spec.swapTargetPoolAddress ||
      pool.baseMint !== spec.evaluatedSpotMint || pool.baseSymbol !== spec.evaluatedSpotSymbol)) return "identity";
  if (!source) return spec.walletExecution ? undefined : "legacy";
  if (!matchesCapturedMarket(spec, pool)) return "identity";
  if (source.ir.mode === "token-audit") return tokenAuditIssue(pool, source.ir.capital, source.market, now);
}
