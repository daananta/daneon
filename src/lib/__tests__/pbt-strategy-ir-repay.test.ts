import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { buildGenUiMarketContext, evaluateGenUiApp } from "@/lib/genui-engine";
import {
  compileStrategyIR,
  validateStrategyIR,
  type ConditionalTriggerLeg,
  type StrategyIRInput,
} from "@/lib/strategy-ir";
import {
  arbBorrowForCollateral,
  arbCapital,
  arbCollateralLeg,
  arbHorizonDays,
  arbLocale,
  arbMultiRepayIR,
  arbReserveLeg,
  arbSpotLeg,
  arbSupplyLeg,
  arbWalletFunding,
  defaultInputs,
  makeEvidence,
} from "./helpers/pbt-strategy-ir-arbs";

describe("Layer 1D PBT — Double-Entry Repay Conservation & Adversarial Repay Triggers", () => {
  const evidence = makeEvidence();

  // =========================================================================
  // Invariant 2: Double-Entry Accounting across Repay Trigger Threshold
  // =========================================================================
  it("PBT-1.2: Double-Entry Repay Conservation across trig+0.05% -> trig-0.05% (reserve/supply/spot, volatile & shared)", () => {
    const arbRepayScenario = fc.oneof(
      fc
        .tuple(
          arbLocale,
          arbCapital,
          arbHorizonDays,
          arbCollateralLeg("col_1", arbWalletFunding()),
          fc.oneof(
            arbReserveLeg("rep_src", arbWalletFunding()),
            arbSupplyLeg("rep_src", arbWalletFunding()),
            arbSpotLeg("rep_src", arbWalletFunding()),
          ),
          arbBorrowForCollateral("bor_1", "col_1", { min: 1, max: 4 }),
          fc.integer({ min: -95, max: -5 }),
        )
        .map(([locale, capital, horizonDays, colLeg, repSrc, borLeg, trigPct]): StrategyIRInput => ({
          mode: "strategy",
          locale,
          capital,
          horizonDays,
          shockRange: { minPct: -90, maxPct: 80 },
          leverageAllowed: true,
          legs: [
            colLeg,
            repSrc,
            borLeg,
            {
              id: "trig_1",
              kind: "conditional-trigger",
              watchAsset: "SOL",
              triggerPct: trigPct,
              direction: "drop",
              action: "repay",
              sourceLegId: repSrc.id,
              targetLegId: borLeg.id,
            },
          ],
        })),
      arbMultiRepayIR.map((ir) => ({ ...ir, shockRange: { minPct: -90, maxPct: 80 } })),
    );

    fc.assert(
      fc.property(arbRepayScenario, (rawIr) => {
        const validated = validateStrategyIR(rawIr);
        expect(validated.ok, `Validation failed: ${validated.errors.join("; ")}`).toBe(true);
        const ir = validated.ir!;

        const compiled = compileStrategyIR(ir, evidence);
        const spec = compiled.spec;
        expect(spec.mathAudit?.verified, `mathAudit failed: ${(spec.mathAudit?.hardErrors ?? []).join("; ")}`).toBe(true);

        const mkt = buildGenUiMarketContext(compiled.primary.pool);
        const baseInputs = defaultInputs(spec);

        const triggers = ir.legs.filter(
          (l): l is ConditionalTriggerLeg => l.kind === "conditional-trigger" && l.action === "repay",
        );

        for (const trig of triggers) {
          const singleTrig = triggers.length === 1;
          const trigKey = singleTrig ? "triggerPct" : `${trig.id}_trigPct`;
          const trigVal =
            baseInputs[trigKey] ??
            (trig.direction === "drop" ? -Math.round(Math.min(85, Math.max(5, Math.abs(trig.triggerPct)))) : trig.triggerPct);

          const evBefore = evaluateGenUiApp(spec, { ...baseInputs, shockPct: trigVal + 0.05 }, mkt);
          const evAfter = evaluateGenUiApp(spec, { ...baseInputs, shockPct: trigVal - 0.05 }, mkt);
          const evSlopeProbe = evaluateGenUiApp(spec, { ...baseInputs, shockPct: trigVal + 0.15 }, mkt);

          expect(evBefore.formulaErrors).toEqual([]);
          expect(evAfter.formulaErrors).toEqual([]);

          const dAssets = evAfter.computed.totalAssetsUsd - evBefore.computed.totalAssetsUsd;
          const dDebt = evAfter.computed.totalDebtUsd - evBefore.computed.totalDebtUsd;
          const dEquity = evAfter.computed.netEquityUsd - evBefore.computed.netEquityUsd;

          const contAssetsSlope = evBefore.computed.totalAssetsUsd - evSlopeProbe.computed.totalAssetsUsd;
          const contDebtSlope = evBefore.computed.totalDebtUsd - evSlopeProbe.computed.totalDebtUsd;
          const contEquitySlope = evBefore.computed.netEquityUsd - evSlopeProbe.computed.netEquityUsd;

          const jumpAssets = dAssets - contAssetsSlope;
          const jumpDebt = dDebt - contDebtSlope;
          const jumpEquity = dEquity - contEquitySlope;

          const scale = Math.max(1, evBefore.scope.capitalUsd);
          expect(Math.abs(jumpAssets - jumpDebt)).toBeLessThanOrEqual(Math.max(1e-2, scale * 1e-4));
          expect(jumpEquity).toBeLessThanOrEqual(Math.max(1e-2, scale * 1e-4));
        }
      }),
      { seed: 2026121102, numRuns: 100 },
    );
  }, 15_000);

  it("PBT-1.2b: Adversarial repay triggers (looped-collateral source rejected; rise-direction repay strictly conserves double-entry)", () => {
    const arbAdversarialRepayIR: fc.Arbitrary<StrategyIRInput> = fc
      .tuple(
        arbLocale,
        arbCapital,
        arbHorizonDays,
        arbCollateralLeg("col_1", arbWalletFunding()),
        fc.oneof(
          arbSupplyLeg("shared_col", arbWalletFunding()),
          arbSpotLeg("shared_col", arbWalletFunding()),
          arbReserveLeg("shared_col", arbWalletFunding()),
        ),
        arbBorrowForCollateral("bor_1", "col_1", { min: 1, max: 2 }),
        arbBorrowForCollateral("bor_2", "shared_col", { min: 1, max: 3 }),
        fc.constantFrom<"drop" | "rise">("drop", "rise"),
        fc.integer({ min: 10, max: 85 }),
      )
      .map(([locale, capital, horizonDays, col1, sharedCol, bor1, bor2, direction, mag]) => ({
        mode: "strategy",
        locale,
        capital,
        horizonDays,
        shockRange: { minPct: -90, maxPct: 120 },
        leverageAllowed: true,
        legs: [
          col1,
          sharedCol,
          bor1,
          bor2,
          {
            id: "trig_adv",
            kind: "conditional-trigger",
            watchAsset: "SOL",
            triggerPct: direction === "drop" ? -mag : mag,
            direction,
            action: "repay",
            sourceLegId: sharedCol.id,
            targetLegId: bor1.id,
          },
        ],
      }));

    fc.assert(
      fc.property(arbAdversarialRepayIR, (rawIr) => {
        const bor2 = rawIr.legs?.find((l) => l.id === "bor_2");
        const isLoopedSource = bor2?.kind === "borrow" && (bor2.loopIterations ?? 1) >= 2;
        const validated = validateStrategyIR(rawIr);

        if (isLoopedSource) {
          expect(validated.ok).toBe(false);
          return;
        }
        expect(validated.ok).toBe(true);
        const ir = validated.ir!;
        const compiled = compileStrategyIR(ir, evidence);
        const spec = compiled.spec;
        expect(spec.mathAudit?.verified).toBe(true);

        const mkt = buildGenUiMarketContext(compiled.primary.pool);
        const base = defaultInputs(spec);
        const trig = ir.legs.find((l): l is ConditionalTriggerLeg => l.kind === "conditional-trigger")!;
        const trigVal = base.triggerPct ?? trig.triggerPct;

        const preShock = trig.direction === "drop" ? trigVal + 0.05 : trigVal - 0.05;
        const postShock = trig.direction === "drop" ? trigVal - 0.05 : trigVal + 0.05;
        const slopeProbe = trig.direction === "drop" ? trigVal + 0.15 : trigVal - 0.15;

        const evBefore = evaluateGenUiApp(spec, { ...base, shockPct: preShock }, mkt);
        const evAfter = evaluateGenUiApp(spec, { ...base, shockPct: postShock }, mkt);
        const evProbe = evaluateGenUiApp(spec, { ...base, shockPct: slopeProbe }, mkt);

        const jumpAssets =
          (evAfter.computed.totalAssetsUsd - evBefore.computed.totalAssetsUsd) -
          (evBefore.computed.totalAssetsUsd - evProbe.computed.totalAssetsUsd);
        const jumpDebt =
          (evAfter.computed.totalDebtUsd - evBefore.computed.totalDebtUsd) -
          (evBefore.computed.totalDebtUsd - evProbe.computed.totalDebtUsd);
        const scale = Math.max(1, evBefore.scope.capitalUsd);

        expect(Math.abs(jumpAssets - jumpDebt)).toBeLessThanOrEqual(Math.max(1e-2, scale * 1e-4));
      }),
      { seed: 2026121199, numRuns: 100 },
    );
  }, 15_000);

  // Permanent shrunk counterexample regressions (Bugs #7 & #8)
  it("Regressions #7 & #8: -85% drop trigger slider bounds & looped-collateral repay source rejection", () => {
    const reg7 = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 100, denomination: "usd", symbol: "USDC" },
      horizonDays: 1,
      shockRange: { minPct: -90, maxPct: 80 },
      leverageAllowed: true,
      legs: [
        { id: "col_a", kind: "reserve", asset: "USDC", funding: { source: "wallet", weightPct: 50 } },
        { id: "repay_src", kind: "reserve", asset: "USDC", funding: { source: "wallet", weightPct: 50 } },
        { id: "bor_a", kind: "borrow", protocol: "kamino", collateralLegId: "col_a", borrowAsset: "USDC", ltvPct: 10, borrowAprPct: 0, liquidationThresholdPct: 70, loopIterations: 1 },
        { id: "trig_a", kind: "conditional-trigger", watchAsset: "SOL", triggerPct: -85, direction: "drop", action: "repay", sourceLegId: "repay_src", targetLegId: "bor_a" },
      ],
    }).ir!;
    const comp7 = compileStrategyIR(reg7, evidence);
    const trigInput7 = comp7.spec.inputs.find((i) => i.key === "triggerPct")!;
    expect(trigInput7.defaultValue).toBe(-85);
    expect(trigInput7.min).toBeLessThanOrEqual(trigInput7.defaultValue);
    expect(comp7.spec.mathAudit?.verified).toBe(true);

    const reg8 = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 100, denomination: "usd", symbol: "USDC" },
      horizonDays: 1,
      shockRange: { minPct: -90, maxPct: 120 },
      leverageAllowed: true,
      legs: [
        { id: "col_1", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 50 } },
        { id: "shared_col", kind: "reserve", asset: "USDC", funding: { source: "wallet", weightPct: 50 } },
        { id: "bor_1", kind: "borrow", protocol: "kamino", collateralLegId: "col_1", borrowAsset: "USDC", ltvPct: 10, borrowAprPct: 0, liquidationThresholdPct: 70, loopIterations: 1 },
        { id: "bor_2", kind: "borrow", protocol: "kamino", collateralLegId: "shared_col", borrowAsset: "USDC", ltvPct: 10, borrowAprPct: 0, liquidationThresholdPct: 70, loopIterations: 2 },
        { id: "trig_adv", kind: "conditional-trigger", watchAsset: "SOL", triggerPct: -10, direction: "drop", action: "repay", sourceLegId: "shared_col", targetLegId: "bor_1" },
      ],
    });
    expect(reg8.ok).toBe(false);
  });
});
