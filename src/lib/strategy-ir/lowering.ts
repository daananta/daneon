import { WALLET_ROOT_NODE_ID } from "@/lib/execution-graph";
import type { GenUiExecutionEdgeSpec, GenUiExecutionStepSpec } from "@/lib/genui-engine";
import { canonicalOnChainAsset, resolveWalletAsset, sameOnChainAsset } from "./assets";
import {
  buildJupiterSwapStep,
  buildLendingWithdrawStep,
  buildLpWithdrawStep,
  splitLpPairAssets,
} from "./lowering-steps";
import type { StrategyIR } from "./schema";
import type { AssetCustody, LendingProtocolId, StepIOContract } from "./types";

interface NodeOutputState {
  asset: string;
  custody: AssetCustody;
  custodyProtocol?: LendingProtocolId;
  custodyDex?: "orca" | "raydium" | "meteora";
}

export interface LowerExecutionPlanInput {
  ir: StrategyIR;
  isVi: boolean;
  resolveMint?: (symbol: string) => string | undefined;
  steps: GenUiExecutionStepSpec[];
  edges: GenUiExecutionEdgeSpec[];
  contracts: Record<string, StepIOContract>;
  totalEquityExpr: string;
  hasWalletFanOut: boolean;
  walletTokenQtyExprById?: ReadonlyMap<string, string>;
}

export interface LowerExecutionPlanResult {
  steps: GenUiExecutionStepSpec[];
  edges: GenUiExecutionEdgeSpec[];
  contracts: Record<string, StepIOContract>;
}

function makeUniqueId(base: string, used: Set<string>): string {
  const clean = base.slice(0, 56);
  if (!used.has(clean)) { used.add(clean); return clean; }
  let n = 2;
  while (used.has(`${clean.slice(0, 52)}_${n}`)) n += 1;
  const candidate = `${clean.slice(0, 52)}_${n}`;
  used.add(candidate);
  return candidate;
}

function replaceDepInStep(step: GenUiExecutionStepSpec, oldDepId: string | undefined, newDepId: string): void {
  const existing = step.dependsOnStepIds ?? (step.dependsOnStepId ? [step.dependsOnStepId] : []);
  const next: string[] = [];
  let replaced = false;
  for (const d of existing) {
    if (oldDepId && d === oldDepId) { if (!next.includes(newDepId)) next.push(newDepId); replaced = true; }
    else if (!next.includes(d)) next.push(d);
  }
  if (!replaced && !next.includes(newDepId)) next.unshift(newDepId);
  step.dependsOnStepId = next[0];
  step.dependsOnStepIds = next;
}

function isNonTransferEdge(edge: GenUiExecutionEdgeSpec): boolean {
  return edge.kind === "loop-back" || edge.kind === "repay-target";
}

/**
 * Execution Lowering Pass — Asset & Custody State Machine (0 Regex).
 * Enforces on-chain Solana asset & custody invariants across EVERY leg and edge:
 * 1. Custody release: `protocol-supply` -> `"wallet"` inserts protocol `Withdraw`;
 *    `lp` -> `"wallet"` inserts DEX `Remove LP`.
 * 2. Asset conversion: `producedAsset !== requiredAsset` inserts `Jupiter Swap (from -> to)`.
 * 3. Value Flow edge labels always reflect the exact on-chain asset flowing along each edge,
 *    and conditional chains never lose distinct trigger thresholds.
 */
export function lowerExecutionPlan(input: LowerExecutionPlanInput): LowerExecutionPlanResult {
  const { ir, isVi, totalEquityExpr, hasWalletFanOut, resolveMint, walletTokenQtyExprById } = input;
  const steps: GenUiExecutionStepSpec[] = input.steps.map((s) => ({
    ...s,
    ...(s.dependsOnStepIds ? { dependsOnStepIds: [...s.dependsOnStepIds] } : {}),
  }));
  const stepById = new Map(steps.map((s) => [s.id, s]));
  const contracts: Record<string, StepIOContract> = { ...input.contracts };
  const usedStepIds = new Set(steps.map((s) => s.id));
  const usedEdgeIds = new Set(input.edges.map((e) => e.id).filter((id): id is string => Boolean(id)));

  const stateByNode = new Map<string, NodeOutputState>([
    [WALLET_ROOT_NODE_ID, { asset: resolveWalletAsset(ir), custody: "wallet" }],
  ]);
  for (const step of steps) {
    const c = contracts[step.id];
    const fallbackDex =
      step.protocol === "orca" || step.protocol === "raydium" || step.protocol === "meteora"
        ? step.protocol
        : undefined;
    stateByNode.set(
      step.id,
      c
        ? {
            asset: c.producedCustody === "lp" ? c.producedAsset : canonicalOnChainAsset(c.producedAsset),
            custody: c.producedCustody,
            ...(c.custodyProtocol ? { custodyProtocol: c.custodyProtocol } : {}),
            ...(c.custodyDex ? { custodyDex: c.custodyDex } : fallbackDex ? { custodyDex: fallbackDex } : {}),
          }
        : { asset: canonicalOnChainAsset(step.outputSymbol), custody: "wallet" },
    );
  }

  const beforeInserts = new Map<string, GenUiExecutionStepSpec[]>();
  const synthCache = new Map<string, string>();
  const synthCondLabelByStep = new Map<string, string>();
  const finalEdges: GenUiExecutionEdgeSpec[] = [];

  const groupCounts = new Map<string, number>();
  const unconditionalGroups = new Set<string>();
  const groupCondKeys = new Map<string, Set<string>>();
  const stepsWithIncomingEdge = new Set<string>();
  for (const edge of input.edges) {
    if (isNonTransferEdge(edge)) continue;
    stepsWithIncomingEdge.add(edge.to);
    const c = contracts[edge.to];
    if (c?.legId) {
      const k = `${edge.from}::${c.legId}`;
      groupCounts.set(k, (groupCounts.get(k) ?? 0) + 1);
      if (edge.kind !== "conditional") {
        unconditionalGroups.add(k);
      } else {
        const set = groupCondKeys.get(k) ?? new Set<string>();
        set.add(edge.conditionLabel?.trim() || "");
        groupCondKeys.set(k, set);
      }
    }
  }

  const registerSynth = (step: GenUiExecutionStepSpec, contract: StepIOContract, outState: NodeOutputState) => {
    stepById.set(step.id, step);
    contracts[step.id] = contract;
    stateByNode.set(step.id, outState);
  };

  const ensureTransition = (
    fromId: string, toStep: GenUiExecutionStepSpec, contract: StepIOContract,
    sourceEdge: GenUiExecutionEdgeSpec | undefined, isCoalescable: boolean,
  ): string | null => {
    const srcState = stateByNode.get(fromId);
    if (!srcState) return null;
    const reqAsset = canonicalOnChainAsset(contract.requiredAsset);
    const needsSupplyWithdraw =
      srcState.custody === "protocol-supply" &&
      contract.requiredCustody === "wallet" &&
      Boolean(srcState.custodyProtocol) &&
      contract.acceptedSupplyProtocol !== srcState.custodyProtocol;
    const needsLpWithdraw =
      srcState.custody === "lp" &&
      contract.requiredCustody === "wallet";
    const postReleaseAsset = needsLpWithdraw
      ? (() => {
          const pair = splitLpPairAssets(srcState.asset);
          return sameOnChainAsset(reqAsset, pair.quote) ? pair.quote : pair.base;
        })()
      : srcState.asset;
    const matchesSecondary =
      Boolean(contract.secondaryRequiredAsset) &&
      sameOnChainAsset(postReleaseAsset, contract.secondaryRequiredAsset!);
    const needsSwap = !sameOnChainAsset(postReleaseAsset, reqAsset) && !matchesSecondary;
    if (!needsSupplyWithdraw && !needsLpWithdraw && !needsSwap) return null;

    const legTag = contract.legId ?? toStep.id;
    const isCond = sourceEdge?.kind === "conditional";
    const groupKey = contract.legId ? `${fromId}::${contract.legId}` : "";
    const groupHasUnconditional = Boolean(groupKey && unconditionalGroups.has(groupKey));
    const hasMultipleCondThresholds = isCoalescable && (groupCondKeys.get(groupKey)?.size ?? 0) > 1;
    const synthIsCond = isCond && !groupHasUnconditional && !hasMultipleCondThresholds;
    const custodyKey = needsSupplyWithdraw
      ? (srcState.custodyProtocol ?? "sup")
      : needsLpWithdraw
        ? `lp_${srcState.custodyDex ?? "orca"}`
        : "w";
    const cacheKey = `${fromId}::${legTag}::${custodyKey}::${srcState.asset}->${reqAsset}::${synthIsCond ? (sourceEdge?.conditionLabel ?? "c") : "v"}`;
    if (isCoalescable && synthCache.has(cacheKey)) return synthCache.get(cacheKey)!;

    const amtFormula = isCoalescable
      ? (contract.budgetFormula ?? sourceEdge?.amountFormula ?? toStep.amountFormula)
      : (sourceEdge?.amountFormula ?? toStep.amountFormula);
    const condFormula = synthIsCond ? toStep.conditionFormula : undefined;
    const fromStep = fromId !== WALLET_ROOT_NODE_ID ? stepById.get(fromId) : undefined;
    const baseFunding: "wallet" | "prior-step" | "borrowed" =
      fromId === WALLET_ROOT_NODE_ID ? "wallet" : fromStep?.action === "borrow" ? "borrowed" : "prior-step";

    const synthSteps: GenUiExecutionStepSpec[] = [];
    let cursorId = fromId;
    let curAsset = srcState.asset;

    if (needsSupplyWithdraw && srcState.custodyProtocol) {
      const wId = makeUniqueId(`step_withdraw_${legTag}`, usedStepIds);
      const built = buildLendingWithdrawStep({
        id: wId, protocol: srcState.custodyProtocol, asset: curAsset, resolveMint,
        fromId, amtFormula, condFormula, isVi, legId: contract.legId,
      });
      synthSteps.push(built.step);
      registerSynth(built.step, built.contract, { asset: curAsset, custody: "wallet" });
      if (synthIsCond && sourceEdge?.conditionLabel) synthCondLabelByStep.set(wId, sourceEdge.conditionLabel);
      finalEdges.push({
        id: makeUniqueId(`edge_${fromId}_${wId}`, usedEdgeIds),
        from: fromId, to: wId,
        kind: synthIsCond ? "conditional" : (sourceEdge?.kind === "conditional" ? "handoff" : (sourceEdge?.kind ?? "handoff")),
        label: synthIsCond ? (isVi ? `Rút ${curAsset}` : `Withdraw ${curAsset}`) : curAsset,
        ...(synthIsCond && sourceEdge?.conditionLabel ? { conditionLabel: sourceEdge.conditionLabel } : {}),
        amountFormula: amtFormula,
        ...(sourceEdge?.sharePctFormula && !synthIsCond ? { sharePctFormula: sourceEdge.sharePctFormula } : {}),
      });
      cursorId = wId;
    } else if (needsLpWithdraw) {
      const wId = makeUniqueId(`step_remove_lp_${legTag}`, usedStepIds);
      const built = buildLpWithdrawStep({
        id: wId, dex: srcState.custodyDex ?? "orca", lpSymbol: curAsset, reqAsset, resolveMint,
        fromId, amtFormula, condFormula, isVi, legId: contract.legId,
      });
      synthSteps.push(built.step);
      registerSynth(built.step, built.contract, { asset: built.releasedAsset, custody: "wallet" });
      if (synthIsCond && sourceEdge?.conditionLabel) synthCondLabelByStep.set(wId, sourceEdge.conditionLabel);
      finalEdges.push({
        id: makeUniqueId(`edge_${fromId}_${wId}`, usedEdgeIds),
        from: fromId, to: wId,
        kind: synthIsCond ? "conditional" : (sourceEdge?.kind === "conditional" ? "handoff" : (sourceEdge?.kind ?? "handoff")),
        label: synthIsCond ? (isVi ? "Rút LP" : "Remove LP") : curAsset,
        ...(synthIsCond && sourceEdge?.conditionLabel ? { conditionLabel: sourceEdge.conditionLabel } : {}),
        amountFormula: amtFormula,
        ...(sourceEdge?.sharePctFormula && !synthIsCond ? { sharePctFormula: sourceEdge.sharePctFormula } : {}),
      });
      cursorId = wId;
      curAsset = built.releasedAsset;
    }

    if (needsSwap) {
      const sId = makeUniqueId(`step_swap_${legTag}`, usedStepIds);
      const isFirst = synthSteps.length === 0;
      const walletTokenQtyFormula =
        fromId === WALLET_ROOT_NODE_ID &&
        isFirst &&
        ir.capital.denomination === "token" &&
        sameOnChainAsset(curAsset, ir.capital.symbol)
          ? ((contract.legId ? walletTokenQtyExprById?.get(contract.legId) : undefined) ??
            (!hasWalletFanOut ? "capitalQty" : undefined))
          : undefined;
      const built = buildJupiterSwapStep({
        id: sId, fromAsset: curAsset, toAsset: reqAsset, cursorId, resolveMint,
        amtFormula,
        ...(walletTokenQtyFormula ? { tokenAmountFormula: walletTokenQtyFormula, tokenAmountUnit: curAsset } : {}),
        condFormula, fundingSource: isFirst ? baseFunding : "prior-step",
        isVi, legId: contract.legId,
      });
      synthSteps.push(built.step);
      registerSynth(built.step, built.contract, { asset: reqAsset, custody: "wallet" });
      if (synthIsCond && sourceEdge?.conditionLabel) synthCondLabelByStep.set(sId, sourceEdge.conditionLabel);
      const swapCondLabel = isVi ? `Đổi ${curAsset}→${reqAsset}` : `Swap ${curAsset}→${reqAsset}`;
      if (!isFirst) {
        finalEdges.push({
          id: makeUniqueId(`edge_${cursorId}_${sId}`, usedEdgeIds),
          from: cursorId, to: sId,
          kind: synthIsCond ? "conditional" : "handoff",
          label: synthIsCond ? swapCondLabel : curAsset,
          amountFormula: amtFormula,
        });
      } else if (fromId !== WALLET_ROOT_NODE_ID || hasWalletFanOut) {
        const isWallet = fromId === WALLET_ROOT_NODE_ID;
        finalEdges.push({
          id: makeUniqueId(`edge_${fromId}_${sId}`, usedEdgeIds),
          from: fromId, to: sId,
          kind: synthIsCond ? "conditional" : isWallet ? "split" : (sourceEdge?.kind === "conditional" ? "handoff" : (sourceEdge?.kind ?? "handoff")),
          label: synthIsCond ? swapCondLabel : curAsset,
          ...(synthIsCond && sourceEdge?.conditionLabel ? { conditionLabel: sourceEdge.conditionLabel } : {}),
          amountFormula: amtFormula,
          ...(isWallet
            ? { sharePctFormula: `pct(${amtFormula}, max(${totalEquityExpr}, 0.0001))` }
            : sourceEdge?.sharePctFormula && !synthIsCond ? { sharePctFormula: sourceEdge.sharePctFormula } : {}),
        });
      }
      cursorId = sId;
    }

    if (isCoalescable) synthCache.set(cacheKey, cursorId);
    const queued = beforeInserts.get(toStep.id) ?? [];
    queued.push(...synthSteps);
    beforeInserts.set(toStep.id, queued);
    return cursorId;
  };

  // Pass A: Lower single-branch root wallet steps without explicit wallet_root edges
  for (const step of steps) {
    if (stepsWithIncomingEdge.has(step.id) || step.fundingSource !== "wallet") continue;
    const contract = contracts[step.id];
    if (!contract) continue;
    const lastId = ensureTransition(WALLET_ROOT_NODE_ID, step, contract, undefined, false);
    if (!lastId) continue;
    replaceDepInStep(step, undefined, lastId);
    step.fundingSource = "prior-step";
    finalEdges.push({
      id: makeUniqueId(`edge_${lastId}_${step.id}`, usedEdgeIds),
      from: lastId, to: step.id, kind: "handoff",
      label: canonicalOnChainAsset(contract.requiredAsset),
      amountFormula: step.amountFormula,
    });
  }

  // Pass B: Lower every explicit edge while preserving loop-back & repay-target semantics
  for (const edge of input.edges) {
    if (isNonTransferEdge(edge)) { finalEdges.push(edge); continue; }
    const toStep = stepById.get(edge.to);
    const contract = contracts[edge.to];
    if (!toStep || !contract) { finalEdges.push(edge); continue; }
    const isCoalescable = Boolean(contract.legId && (groupCounts.get(`${edge.from}::${contract.legId}`) ?? 0) >= 2);
    const lastId = ensureTransition(edge.from, toStep, contract, edge, isCoalescable);

    if (!lastId) {
      const fromState = stateByNode.get(edge.from);
      const isValueFlow = edge.kind === "split" || edge.kind === "merge" || edge.kind === "handoff";
      finalEdges.push(fromState && isValueFlow ? { ...edge, label: fromState.asset } : edge);
      continue;
    }

    replaceDepInStep(toStep, edge.from === WALLET_ROOT_NODE_ID ? undefined : edge.from, lastId);
    if (
      toStep.fundingSource === "wallet" ||
      (toStep.fundingSource === "borrowed" &&
        !(toStep.dependsOnStepIds ?? []).some((id) => stepById.get(id)?.action === "borrow"))
    ) {
      toStep.fundingSource = "prior-step";
    }
    const flowAsset = stateByNode.get(lastId)?.asset ?? canonicalOnChainAsset(contract.requiredAsset);

    if (edge.kind === "conditional") {
      const inheritedCond = synthCondLabelByStep.get(lastId);
      const keepCondLabel = Boolean(edge.conditionLabel && inheritedCond !== edge.conditionLabel);
      finalEdges.push({
        id: makeUniqueId(`edge_${lastId}_${toStep.id}`, usedEdgeIds),
        from: lastId, to: toStep.id, kind: "conditional",
        label: edge.label ?? flowAsset,
        ...(keepCondLabel ? { conditionLabel: edge.conditionLabel } : {}),
        ...(edge.amountFormula ? { amountFormula: edge.amountFormula } : {}),
      });
    } else {
      const denomExpr = isCoalescable ? contract.budgetFormula : undefined;
      finalEdges.push({
        id: makeUniqueId(`edge_${lastId}_${toStep.id}`, usedEdgeIds),
        from: lastId, to: toStep.id,
        kind: isCoalescable ? edge.kind : "handoff",
        label: flowAsset,
        ...(edge.amountFormula ? { amountFormula: edge.amountFormula } : {}),
        ...(isCoalescable && edge.amountFormula && denomExpr
          ? { sharePctFormula: `pct(${edge.amountFormula}, max(${denomExpr}, 0.0001))` }
          : {}),
      });
    }
  }

  const orderedSteps: GenUiExecutionStepSpec[] = [];
  for (const step of steps) {
    const pre = beforeInserts.get(step.id);
    if (pre) orderedSteps.push(...pre);
    orderedSteps.push(step);
  }
  return { steps: orderedSteps, edges: finalEdges, contracts };
}
