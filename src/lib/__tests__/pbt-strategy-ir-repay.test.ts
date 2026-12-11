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
  arbDerivedRepayIR,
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
      arbDerivedRepayIR,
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
        const jumpEquity =
          (evAfter.computed.netEquityUsd - evBefore.computed.netEquityUsd) -
          (evBefore.computed.netEquityUsd - evProbe.computed.netEquityUsd);
        const scale = Math.max(1, evBefore.scope.capitalUsd);

        expect(Math.abs(jumpAssets - jumpDebt)).toBeLessThanOrEqual(Math.max(1e-2, scale * 1e-4));
        expect(jumpEquity).toBeLessThanOrEqual(Math.max(1e-2, scale * 1e-4));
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

  // Permanent regressions for Review Bugs #14 & #15 (Derived repay source & token-audit slippage+repay double-entry)
  it("Regressions #14 & #15: Derived repay source (wallet-parent, own-borrow, child-bearing wallet) actively repays with exact double-entry AND token-audit slippagePct>0 has 0 phantom equity jump", () => {
    // 14A: Derived repay source from wallet-rooted parent_x
    const ir14a = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 10_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -60, maxPct: 60 },
      leverageAllowed: true,
      legs: [
        { id: "col_1", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 50 } },
        { id: "bor_1", kind: "borrow", protocol: "kamino", collateralLegId: "col_1", borrowAsset: "USDC", ltvPct: 40, borrowAprPct: 0 },
        { id: "parent_x", kind: "supply", protocol: "marginfi", asset: "USDC", aprPct: 0, funding: { source: "wallet", weightPct: 50 } },
        { id: "repay_src", kind: "reserve", asset: "USDC", funding: { source: "leg", legId: "parent_x", sharePct: 100 } },
        { id: "trig_1", kind: "conditional-trigger", watchAsset: "SOL", triggerPct: -20, direction: "drop", action: "repay", sourceLegId: "repay_src", targetLegId: "bor_1" },
      ],
    }).ir!;
    const comp14a = compileStrategyIR(ir14a, evidence);
    expect(comp14a.spec.mathAudit?.verified).toBe(true);
    const mkt14a = buildGenUiMarketContext(comp14a.primary.pool);
    const ev14a = evaluateGenUiApp(comp14a.spec, { ...defaultInputs(comp14a.spec), shockPct: -25 }, mkt14a);
    expect(ev14a.computed.bor_1_repayUsed).toBeCloseTo(2_000, 2);
    expect(ev14a.computed.bor_1_debt).toBeCloseTo(0, 2);
    expect(ev14a.computed.repay_src_val).toBeCloseTo(3_000, 2);

    // 14B: Derived repay source from own borrow
    const ir14b = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 10_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -60, maxPct: 60 },
      leverageAllowed: true,
      legs: [
        { id: "col_1", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 100 } },
        { id: "bor_1", kind: "borrow", protocol: "kamino", collateralLegId: "col_1", borrowAsset: "USDC", ltvPct: 40, borrowAprPct: 0 },
        { id: "repay_src", kind: "reserve", asset: "USDC", funding: { source: "leg", legId: "bor_1", sharePct: 100 } },
        { id: "trig_1", kind: "conditional-trigger", watchAsset: "SOL", triggerPct: -20, direction: "drop", action: "repay", sourceLegId: "repay_src", targetLegId: "bor_1" },
      ],
    }).ir!;
    const comp14b = compileStrategyIR(ir14b, evidence);
    expect(comp14b.spec.mathAudit?.verified).toBe(true);
    const ev14b = evaluateGenUiApp(comp14b.spec, { ...defaultInputs(comp14b.spec), shockPct: -25 }, buildGenUiMarketContext(comp14b.primary.pool));
    expect(ev14b.computed.bor_1_repayUsed).toBeCloseTo(4_000, 2);
    expect(ev14b.computed.bor_1_debt).toBeCloseTo(0, 2);
    expect(ev14b.computed.repay_src_val).toBeCloseTo(0, 2);

    // 14C: Wallet repay source WITH downstream derived child (must repay only retained share, 0 phantom equity)
    const ir14c = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 10_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -60, maxPct: 60 },
      leverageAllowed: true,
      legs: [
        { id: "col_1", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 50 } },
        { id: "bor_1", kind: "borrow", protocol: "kamino", collateralLegId: "col_1", borrowAsset: "USDC", ltvPct: 60, borrowAprPct: 0 },
        { id: "repay_src", kind: "reserve", asset: "USDC", funding: { source: "wallet", weightPct: 50 } },
        { id: "child_1", kind: "spot", asset: "PAXG", funding: { source: "leg", legId: "repay_src", sharePct: 60 } },
        { id: "trig_1", kind: "conditional-trigger", watchAsset: "SOL", triggerPct: -20, direction: "drop", action: "repay", sourceLegId: "repay_src", targetLegId: "bor_1" },
      ],
    }).ir!;
    const comp14c = compileStrategyIR(ir14c, evidence);
    const mkt14c = buildGenUiMarketContext(comp14c.primary.pool);
    const base14c = defaultInputs(comp14c.spec);
    const evBefore14c = evaluateGenUiApp(comp14c.spec, { ...base14c, shockPct: -19.95 }, mkt14c);
    const evAfter14c = evaluateGenUiApp(comp14c.spec, { ...base14c, shockPct: -20.05 }, mkt14c);
    const evProbe14c = evaluateGenUiApp(comp14c.spec, { ...base14c, shockPct: -19.85 }, mkt14c);
    const jumpEq14c =
      (evAfter14c.computed.netEquityUsd - evBefore14c.computed.netEquityUsd) -
      (evBefore14c.computed.netEquityUsd - evProbe14c.computed.netEquityUsd);
    expect(evAfter14c.computed.bor_1_repayUsed).toBeCloseTo(2_000, 2);
    expect(Math.abs(jumpEq14c)).toBeLessThanOrEqual(0.05);

    // 15: token-audit mode with slippagePct = 10% + repay trigger has 0 phantom equity jump
    const ir15 = validateStrategyIR({
      mode: "token-audit",
      locale: "en",
      capital: { amount: 10_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      leverageAllowed: true,
      legs: [
        { id: "sp1", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 30 } },
        { id: "col1", kind: "supply", protocol: "kamino", asset: "SOL", funding: { source: "wallet", weightPct: 70 } },
        { id: "bor1", kind: "borrow", protocol: "kamino", collateralLegId: "col1", borrowAsset: "USDC", ltvPct: 60, borrowAprPct: 0 },
        { id: "tr1", kind: "conditional-trigger", watchAsset: "SOL", triggerPct: -20, direction: "drop", action: "repay", sourceLegId: "sp1", targetLegId: "bor1" },
      ],
    }).ir!;
    const comp15 = compileStrategyIR(ir15, evidence);
    const mkt15 = buildGenUiMarketContext(comp15.primary.pool);
    const base15 = { ...defaultInputs(comp15.spec), slippagePct: 10 };
    const evBefore15 = evaluateGenUiApp(comp15.spec, { ...base15, shockPct: -19.95 }, mkt15);
    const evAfter15 = evaluateGenUiApp(comp15.spec, { ...base15, shockPct: -20.05 }, mkt15);
    const evProbe15 = evaluateGenUiApp(comp15.spec, { ...base15, shockPct: -19.85 }, mkt15);
    const jumpEq15 =
      (evAfter15.computed.netEquityUsd - evBefore15.computed.netEquityUsd) -
      (evBefore15.computed.netEquityUsd - evProbe15.computed.netEquityUsd);
    expect(Math.abs(jumpEq15)).toBeLessThanOrEqual(0.05);
  });
});
