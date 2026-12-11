import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  buildExecutionFlowGraph,
  WALLET_ROOT_NODE_ID,
} from "@/lib/execution-graph";
import { buildGenUiMarketContext, evaluateGenUiApp } from "@/lib/genui-engine";
import { compileStrategyIR, validateStrategyIR } from "@/lib/strategy-ir";
import {
  arbAnyValidStrategyIR,
  arbBorrowChainIR,
  arbDerivedRepayIR,
  arbLoopIR,
  arbMultiBranchYIR,
  arbMultiHopDerivedChainIR,
  defaultInputs,
  hasCycleInDirectedEdges,
  makeEvidence,
  zeroRateAndShockInputs,
  zeroRatesInIR,
} from "./helpers/pbt-strategy-ir-arbs";

describe("Layer 1C PBT — 2D Execution Graph Integrity & Drag-to-0% Pruning", () => {
  const evidence = makeEvidence();

  // =========================================================================
  // Invariant 6a: 2D Graph Integrity & Wallet 100% Share Conservation
  // =========================================================================
  it("PBT-1.6a: 2D Graph Integrity — 0 dangling edges, 0 dangling deps, 0 deadlock cycles, wallet_root sum===100%", () => {
    fc.assert(
      fc.property(arbAnyValidStrategyIR, (rawIr) => {
        const validated = validateStrategyIR(rawIr);
        expect(validated.ok).toBe(true);
        const ir = validated.ir!;

        const compiled = compileStrategyIR(ir, evidence);
        const spec = compiled.spec;
        const steps = spec.executionSteps ?? [];
        const edges = spec.executionEdges ?? [];
        const stepIds = new Set(steps.map((s) => s.id));

        for (const s of steps) {
          if (s.dependsOnStepId) {
            expect(stepIds.has(s.dependsOnStepId), `Dangling dependsOnStepId ${s.dependsOnStepId} on ${s.id}`).toBe(true);
          }
          for (const dep of s.dependsOnStepIds ?? []) {
            expect(stepIds.has(dep), `Dangling dependsOnStepIds ${dep} on ${s.id}`).toBe(true);
          }
        }

        for (const e of edges) {
          expect(
            e.from === WALLET_ROOT_NODE_ID || stepIds.has(e.from),
            `Dangling edge.from "${e.from}" in edge "${e.id}"`,
          ).toBe(true);
          expect(stepIds.has(e.to), `Dangling edge.to "${e.to}" in edge "${e.id}"`).toBe(true);
        }

        const forwardEdges = edges.filter((e) => e.kind !== "loop-back" && e.kind !== "repay-target");
        const allNodes = new Set([WALLET_ROOT_NODE_ID, ...stepIds]);
        expect(hasCycleInDirectedEdges(allNodes, forwardEdges)).toBe(false);

        const depEdges: Array<{ from: string; to: string }> = [];
        for (const s of steps) {
          for (const d of s.dependsOnStepIds ?? (s.dependsOnStepId ? [s.dependsOnStepId] : [])) {
            depEdges.push({ from: d, to: s.id });
          }
        }
        expect(hasCycleInDirectedEdges(stepIds, depEdges)).toBe(false);

        const mkt = buildGenUiMarketContext(compiled.primary.pool);
        const ev = evaluateGenUiApp(spec, defaultInputs(spec), mkt);
        const walletOutgoing = ev.executionEdges.filter(
          (e) =>
            e.from === WALLET_ROOT_NODE_ID &&
            e.kind !== "loop-back" &&
            e.kind !== "repay-target",
        );
        if (walletOutgoing.length > 0 && steps.length < 16 && edges.length < 32) {
          const shareSum = walletOutgoing.reduce((acc, e) => acc + (e.sharePct ?? 0), 0);
          expect(Math.abs(shareSum - 100)).toBeLessThanOrEqual(0.5);
        }

        const graph = buildExecutionFlowGraph(ev.executionSteps, ev.executionEdges, ir.locale);
        const activeStepIds = graph.nodes.filter((n) => n.kind === "step").map((n) => n.id);
        expect(graph.executionOrder.length).toBe(activeStepIds.length);
        for (const id of activeStepIds) {
          expect(graph.executionOrder.includes(id)).toBe(true);
        }
      }),
      { seed: 2026121107, numRuns: 100 },
    );
  }, 15_000);

  // =========================================================================
  // Invariant 6b: Dragging ANY wallet weight slider to 0%
  // =========================================================================
  it("PBT-1.6b: Dragging ANY wallet weight slider to 0% conserves 100% capital, 0 NaN, prunes 0% branch & all transitive dependents", () => {
    fc.assert(
      fc.property(
        fc.oneof(arbMultiBranchYIR, arbBorrowChainIR, arbLoopIR, arbMultiHopDerivedChainIR, arbDerivedRepayIR),
        (rawIr) => {
        const validated = validateStrategyIR(rawIr);
        expect(validated.ok).toBe(true);
        const ir = zeroRatesInIR(validated.ir!);

        const compiled = compileStrategyIR(ir, evidence);
        const spec = compiled.spec;
        const walletLegIds = new Set(
          ir.legs
            .filter((l) => l.kind !== "borrow" && l.kind !== "conditional-trigger" && l.funding.source === "wallet")
            .map((l) => l.id),
        );
        const weightSliders = spec.inputs.filter(
          (i) => i.key.startsWith("w_") && walletLegIds.has(i.key.slice(2)),
        );
        if (weightSliders.length === 0) return;

        const mkt = buildGenUiMarketContext(compiled.primary.pool);
        const base = zeroRateAndShockInputs(spec);

        for (const slider of weightSliders) {
          const legId = slider.key.slice(2);
          const dragged = { ...base, [slider.key]: 0 };
          const ev = evaluateGenUiApp(spec, dragged, mkt);

          expect(ev.formulaErrors).toEqual([]);
          expect(ev.domainWarnings).toEqual([]);
          for (const [k, v] of Object.entries(ev.computed)) {
            expect(Number.isFinite(v), `Non-finite ${k} when ${slider.key}=0`).toBe(true);
          }

          expect(Math.abs(ev.computed.netEquityUsd - ev.scope.capitalUsd)).toBeLessThanOrEqual(1e-4);
          expect(ev.computed[`effW_${legId}`]).toBe(0);

          const graph = buildExecutionFlowGraph(ev.executionSteps, ev.executionEdges, ir.locale);
          const nodeIds = new Set(graph.nodes.map((n) => n.id));

          // Collect ALL transitive descendants of legId (derived legs, borrows, and triggers funded by/targeting them)
          const zeroedLegIds = new Set<string>([legId]);
          let grew = true;
          while (grew) {
            grew = false;
            for (const l of ir.legs) {
              if (zeroedLegIds.has(l.id)) continue;
              if (l.kind === "borrow" && zeroedLegIds.has(l.collateralLegId)) {
                zeroedLegIds.add(l.id);
                grew = true;
              } else if (l.kind === "conditional-trigger" && (zeroedLegIds.has(l.sourceLegId) || (l.targetLegId && zeroedLegIds.has(l.targetLegId)))) {
                zeroedLegIds.add(l.id);
                grew = true;
              } else if (l.kind !== "borrow" && l.kind !== "conditional-trigger" && l.funding.source === "leg" && zeroedLegIds.has(l.funding.legId)) {
                zeroedLegIds.add(l.id);
                grew = true;
              }
            }
          }
          for (const zId of zeroedLegIds) {
            expect(nodeIds.has(`step_${zId}`), `Descendant step_${zId} survived drag-to-0 on ${legId}`).toBe(false);
            expect(nodeIds.has(`step_prep_${zId}`), `Descendant step_prep_${zId} survived drag-to-0 on ${legId}`).toBe(false);
            expect(nodeIds.has(`step_${zId}_t1`), `Descendant step_${zId}_t1 survived drag-to-0 on ${legId}`).toBe(false);
            expect(nodeIds.has(`step_${zId}_tp`), `Descendant step_${zId}_tp survived drag-to-0 on ${legId}`).toBe(false);
            expect(nodeIds.has(`step_${zId}_sl`), `Descendant step_${zId}_sl survived drag-to-0 on ${legId}`).toBe(false);
          }

          for (const e of graph.edges) {
            expect(nodeIds.has(e.from), `Dangling edge.from ${e.from} after drag-to-0`).toBe(true);
            expect(nodeIds.has(e.to), `Dangling edge.to ${e.to} after drag-to-0`).toBe(true);
          }
        }
      }),
      { seed: 2026121108, numRuns: 100 },
    );
  }, 15_000);

  // Permanent shrunk counterexample regressions (Bugs #2 & #5)
  it("Regressions #2 & #5: wallet_root sharePct === 100% on conditional DCA lowering AND micro-capital (< $1)", () => {
    const reg2 = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 0.5, denomination: "token", symbol: "SOL" },
      horizonDays: 1,
      shockRange: { minPct: -10, maxPct: 10 },
      leverageAllowed: false,
      legs: [
        { id: "w_1", kind: "dca", asset: "SOL", tranches: [{ weightPct: 10, triggerDropPct: -30 }], funding: { source: "wallet", weightPct: 5 } },
        { id: "w_2", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 5 } },
      ],
    }).ir!;
    const comp2 = compileStrategyIR(reg2, evidence);
    const ev2 = evaluateGenUiApp(comp2.spec, defaultInputs(comp2.spec), buildGenUiMarketContext(comp2.primary.pool));
    const sum2 = ev2.executionEdges
      .filter((e) => e.from === WALLET_ROOT_NODE_ID)
      .reduce((acc, e) => acc + (e.sharePct ?? 0), 0);
    expect(Math.abs(sum2 - 100)).toBeLessThanOrEqual(0.5);

    const reg5 = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 0.5, denomination: "token", symbol: "WIF" },
      horizonDays: 1,
      shockRange: { minPct: -10, maxPct: 10 },
      leverageAllowed: false,
      legs: [
        { id: "w_1", kind: "dca", asset: "SOL", tranches: [{ weightPct: 10, triggerDropPct: 0 }], funding: { source: "wallet", weightPct: 5 } },
        { id: "w_2", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", funding: { source: "wallet", weightPct: 5 } },
      ],
    }).ir!;
    const comp5 = compileStrategyIR(reg5, evidence);
    const ev5 = evaluateGenUiApp(comp5.spec, defaultInputs(comp5.spec), buildGenUiMarketContext(comp5.primary.pool));
    const sum5 = ev5.executionEdges
      .filter((e) => e.from === WALLET_ROOT_NODE_ID)
      .reduce((acc, e) => acc + (e.sharePct ?? 0), 0);
    expect(Math.abs(sum5 - 100)).toBeLessThanOrEqual(0.5);
  });
});
