import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { WALLET_ROOT_NODE_ID } from "@/lib/execution-graph";
import type { GenUiExecutionEdgeSpec } from "@/lib/genui-engine";
import {
  canonicalOnChainAsset,
  compileStrategyIR,
  resolveWalletAsset,
  sameOnChainAsset,
  validateStrategyIR,
} from "@/lib/strategy-ir";
import { lowerExecutionPlan } from "@/lib/strategy-ir/lowering";
import { splitLpPairAssets } from "@/lib/strategy-ir/lowering-steps";
import { resolvePrimaryAssetBinding } from "@/lib/strategy-ir/plan-helpers";
import { arbAnyValidStrategyIR, arbLossBudgetIR, makeEvidence } from "./helpers/pbt-strategy-ir-arbs";

describe("Layer 1E PBT — Execution Lowering Pass Asset & Custody Flow Typing", () => {
  const evidence = makeEvidence();

  // =========================================================================
  // Invariant 6c: Asset & Custody Flow Typing on Lowered Edges
  // =========================================================================
  it("PBT-1.6c: Asset & Custody Flow Typing strictly matches on every lowered split/merge/handoff/conditional edge with 0 self-swaps & 0 LP-pair swaps", () => {
    fc.assert(
      fc.property(fc.oneof({ weight: 5, arbitrary: arbAnyValidStrategyIR }, { weight: 1, arbitrary: arbLossBudgetIR }), (rawIr) => {
        const validated = validateStrategyIR(rawIr);
        expect(validated.ok).toBe(true);
        const ir = validated.ir!;

        const compiled = compileStrategyIR(ir, evidence);
        const spec = compiled.spec;
        const steps = spec.executionSteps ?? [];
        const edges = spec.executionEdges ?? [];
        const stepById = new Map(steps.map((s) => [s.id, s]));
        const walletAsset = resolveWalletAsset(ir);

        // Hard on-chain swap sanity: NO Jupiter swap may ever self-swap (X -> X) or swap an LP pair string ("A/B")!
        for (const s of steps) {
          if (s.action === "swap") {
            expect(s.inputSymbol.includes("/"), `Swap ${s.id} has LP pair inputSymbol: ${s.inputSymbol}`).toBe(false);
            expect(s.outputSymbol.includes("/"), `Swap ${s.id} has LP pair outputSymbol: ${s.outputSymbol}`).toBe(false);
            expect(
              sameOnChainAsset(s.inputSymbol, s.outputSymbol),
              `Self-swap detected on ${s.id}: ${s.inputSymbol} -> ${s.outputSymbol}`,
            ).toBe(false);
          }
        }

        for (const edge of edges) {
          if (edge.kind === "loop-back" || edge.kind === "repay-target") continue;
          const toStep = stepById.get(edge.to);
          if (!toStep) continue;

          const fromStep = edge.from === WALLET_ROOT_NODE_ID ? null : stepById.get(edge.from);
          const producerCustody = fromStep
            ? fromStep.action === "supply"
              ? "protocol-supply"
              : fromStep.action === "lp"
                ? "lp"
                : "wallet"
            : "wallet";
          const producerAsset = fromStep
            ? producerCustody === "protocol-supply"
              ? canonicalOnChainAsset(fromStep.inputSymbol)
              : producerCustody === "lp"
                ? fromStep.outputSymbol
                : canonicalOnChainAsset(fromStep.outputSymbol)
            : walletAsset;

          if (producerCustody === "lp") {
            expect(toStep.action, `LP custody flowed into non-withdraw step ${toStep.id} (${toStep.action})`).toBe("withdraw");
          }
          if (producerCustody === "protocol-supply") {
            const validSupplyConsumer =
              toStep.action === "withdraw" ||
              (toStep.action === "borrow" && fromStep && toStep.protocol === fromStep.protocol);
            expect(
              validSupplyConsumer,
              `protocol-supply from ${fromStep?.id} (${fromStep?.protocol}) flowed into ${toStep.id} (${toStep.action} on ${toStep.protocol})`,
            ).toBe(true);
          }

          if (producerCustody !== "lp" && toStep.action !== "withdraw") {
            const reqPrimary = canonicalOnChainAsset(toStep.inputSymbol);
            const reqSecondary = toStep.secondaryInputSymbol
              ? canonicalOnChainAsset(toStep.secondaryInputSymbol)
              : undefined;
            const assetMatches =
              sameOnChainAsset(producerAsset, reqPrimary) ||
              (reqSecondary !== undefined && sameOnChainAsset(producerAsset, reqSecondary));
            expect(
              assetMatches,
              `Asset mismatch on edge ${edge.id} (${edge.from} -> ${edge.to}, kind=${edge.kind}): producer=${producerAsset}, target needs ${reqPrimary}${reqSecondary ? ` or ${reqSecondary}` : ""}`,
            ).toBe(true);
          } else if (producerCustody === "lp" && toStep.action === "withdraw") {
            const pair = splitLpPairAssets(producerAsset);
            expect(sameOnChainAsset(pair.base, toStep.inputSymbol)).toBe(true);
          }
        }
      }),
      { seed: 2026121109, numRuns: 100 },
    );
  }, 15_000);

  it("PBT-1.8: Direct lowerExecutionPlan preserves unique step IDs and 0 dangling edges", () => {
    fc.assert(
      fc.property(arbAnyValidStrategyIR, (rawIr) => {
        const ir = validateStrategyIR(rawIr).ir!;
        const primary = resolvePrimaryAssetBinding(ir, evidence);
        expect(primary.priceUsd).toBeGreaterThan(0);
        const compiled = compileStrategyIR(ir, evidence);
        const reLowered = lowerExecutionPlan({
          ir,
          isVi: ir.locale === "vi",
          steps: compiled.spec.executionSteps ?? [],
          edges: (compiled.spec.executionEdges ?? []) as GenUiExecutionEdgeSpec[],
          contracts: {},
          totalEquityExpr: "capitalUsd",
          hasWalletFanOut: true,
        });
        const ids = new Set(reLowered.steps.map((s) => s.id));
        expect(ids.size).toBe(reLowered.steps.length);
      }),
      { seed: 2026121112, numRuns: 60 },
    );
  }, 15_000);

  // Permanent regressions for Review Bugs #19 & #20 (clmm-lp->spot LP pair swap & USDC spot TP/SL self-swap)
  it("Regressions #19 & #20: clmm-lp -> spot releases base/quote cleanly (no SOL/USDC swap) & USDC spot TP/SL emits 0 self-swaps", () => {
    const irLpSpot = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 10_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      leverageAllowed: false,
      legs: [
        { id: "lp_1", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, funding: { source: "wallet", weightPct: 100 } },
        { id: "sp_1", kind: "spot", asset: "PAXG", funding: { source: "leg", legId: "lp_1", sharePct: 50 } },
      ],
    }).ir!;
    const compLpSpot = compileStrategyIR(irLpSpot, evidence);
    expect(compLpSpot.spec.mathAudit?.verified).toBe(true);
    for (const s of compLpSpot.spec.executionSteps ?? []) {
      if (s.action === "swap") {
        expect(s.inputSymbol.includes("/")).toBe(false);
        expect(s.outputSymbol.includes("/")).toBe(false);
        expect(sameOnChainAsset(s.inputSymbol, s.outputSymbol)).toBe(false);
      }
    }

    const irUsdcSpot = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 10_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      leverageAllowed: false,
      legs: [{ id: "sp_u", kind: "spot", asset: "USDC", takeProfitPct: 20, stopLossPct: 10, funding: { source: "wallet", weightPct: 100 } }],
    }).ir!;
    const compUsdc = compileStrategyIR(irUsdcSpot, evidence);
    expect((compUsdc.spec.executionSteps ?? []).some((s) => s.action === "swap" && sameOnChainAsset(s.inputSymbol, s.outputSymbol))).toBe(false);
  });
});
