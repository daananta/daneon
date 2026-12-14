import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { buildGenUiMarketContext, evaluateGenUiApp } from "@/lib/genui-engine";
import {
  compileStrategyIR,
  isStableAsset,
  validateStrategyIR,
} from "@/lib/strategy-ir";
import {
  arbAnyValidStrategyIR,
  arbBorrowChainIR,
  arbDerivedNonBorrowChainIR,
  arbLoopIR,
  arbMultiBranchYIR,
  arbMultiRepayIR,
  arbNonRepayTriggersIR,
  arbSingleBranchIR,
  ASSET_PRICES_USD,
  defaultInputs,
  makeEvidence,
  zeroRateAndShockInputs,
  zeroRatesInIR,
} from "./helpers/pbt-strategy-ir-arbs";

describe("Layer 1A PBT — Strategy IR Equity Conservation & Hard Leverage Lock", () => {
  const evidence = makeEvidence();

  // =========================================================================
  // Invariant 1: Equity Conservation (Zero Double-Count + Non-Primary Token Pricing)
  // =========================================================================
  it("PBT-1.1: Zero Double-Count Equity Conservation at t=0 (shockPct=0, APR/APY=0, slippage=0) including non-primary token capital", () => {
    fc.assert(
      fc.property(arbAnyValidStrategyIR, (rawIr) => {
        const validated = validateStrategyIR(rawIr);
        expect(validated.ok, `Validation failed: ${validated.errors.join("; ")}`).toBe(true);
        const ir = zeroRatesInIR(validated.ir!);

        const compiled = compileStrategyIR(ir, evidence);
        const spec = compiled.spec;
        expect(spec.mathAudit?.verified, `mathAudit failed: ${(spec.mathAudit?.hardErrors ?? []).join("; ")}`).toBe(true);
        // Every slider defaultValue MUST lie strictly inside [min, max], and shockPct must NEVER be frozen
        for (const inp of spec.inputs) {
          expect(inp.defaultValue, `input ${inp.key} defaultValue < min`).toBeGreaterThanOrEqual(inp.min);
          expect(inp.defaultValue, `input ${inp.key} defaultValue > max`).toBeLessThanOrEqual(inp.max);
        }
        expect(spec.inputs.some((i) => i.key === "shockPct")).toBe(true);

        const mkt = buildGenUiMarketContext(compiled.primary.pool);
        const inputs = zeroRateAndShockInputs(spec);
        const ev = evaluateGenUiApp(spec, inputs, mkt);

        expect(ev.formulaErrors).toEqual([]);
        expect(ev.domainWarnings).toEqual([]);

        const totalAssetsUsd = ev.computed.totalAssetsUsd;
        const totalDebtUsd = ev.computed.totalDebtUsd;
        const netEquityUsd = ev.computed.netEquityUsd;
        const capitalUsd = ev.scope.capitalUsd;

        expect(Number.isFinite(totalAssetsUsd)).toBe(true);
        expect(Number.isFinite(totalDebtUsd)).toBe(true);
        expect(Number.isFinite(netEquityUsd)).toBe(true);
        expect(Number.isFinite(capitalUsd)).toBe(true);

        if (ir.capital.denomination === "token" && !isStableAsset(ir.capital.symbol)) {
          const capKey = ir.capital.symbol.toUpperCase();
          const expectedUnit = ASSET_PRICES_USD[capKey];
          if (expectedUnit) {
            const expectedCapUsd = ev.scope.capitalQty * expectedUnit;
            expect(Math.abs(capitalUsd - expectedCapUsd)).toBeLessThanOrEqual(
              Math.max(1e-2, expectedCapUsd * 1e-5),
            );
          }
        }

        expect(Math.abs(totalAssetsUsd - totalDebtUsd - netEquityUsd)).toBeLessThanOrEqual(1e-6);
        expect(Math.abs(netEquityUsd - capitalUsd)).toBeLessThanOrEqual(1e-4);
      }),
      { seed: 2026121101, numRuns: 100 },
    );
  }, 15_000);

  // =========================================================================
  // Invariant 5: Hard Leverage Ban (leverageAllowed === false)
  // =========================================================================
  it("PBT-1.5a: validateStrategyIR rejects 100% of IRs with leverageAllowed=false containing any borrow leg", () => {
    fc.assert(
      fc.property(fc.oneof(arbBorrowChainIR, arbLoopIR, arbMultiRepayIR), (irWithBorrow) => {
        const res = validateStrategyIR({ ...irWithBorrow, leverageAllowed: false });
        expect(res.ok).toBe(false);
        expect(res.errors.some((e) => e.includes("leverageAllowed"))).toBe(true);
      }),
      { seed: 2026121105, numRuns: 150 },
    );
  });

  it("PBT-1.5b: Every valid IR with leverageAllowed=false compiles with totalDebtUsd === 0 and 0 borrow steps", () => {
    const arbUnleveraged = fc.oneof(
      arbSingleBranchIR,
      arbMultiBranchYIR,
      arbDerivedNonBorrowChainIR,
      arbNonRepayTriggersIR,
    );
    fc.assert(
      fc.property(arbUnleveraged, (rawIr) => {
        const validated = validateStrategyIR(rawIr);
        expect(validated.ok, `Validation failed: ${validated.errors.join("; ")}`).toBe(true);
        const ir = validated.ir!;
        expect(ir.leverageAllowed).toBe(false);

        const compiled = compileStrategyIR(ir, evidence);
        const spec = compiled.spec;
        expect(spec.mathAudit?.verified, `mathAudit failed: ${(spec.mathAudit?.hardErrors ?? []).join("; ")}`).toBe(true);
        // Every slider defaultValue MUST lie strictly inside [min, max], and shockPct must NEVER be frozen
        for (const inp of spec.inputs) {
          expect(inp.defaultValue, `input ${inp.key} defaultValue < min`).toBeGreaterThanOrEqual(inp.min);
          expect(inp.defaultValue, `input ${inp.key} defaultValue > max`).toBeLessThanOrEqual(inp.max);
        }
        expect(spec.inputs.some((i) => i.key === "shockPct")).toBe(true);

        const mkt = buildGenUiMarketContext(compiled.primary.pool);
        const ev = evaluateGenUiApp(spec, defaultInputs(spec), mkt);
        expect(ev.computed.totalDebtUsd).toBe(0);
        expect((spec.executionSteps ?? []).some((s) => s.action === "borrow")).toBe(false);
      }),
      { seed: 2026121106, numRuns: 100 },
    );
  }, 15_000);

  // Permanent shrunk counterexample regressions (Bugs #1 & #4)
  it("Regressions #1 & #4: non-primary PAXG CLMM formula length & derived non-borrow leg->leg zero double-count", () => {
    const reg1 = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 5_000, denomination: "token", symbol: "WIF" },
      horizonDays: 9,
      shockRange: { minPct: -25, maxPct: 206 },
      leverageAllowed: false,
      legs: [
        { id: "parent_1", kind: "supply", protocol: "marginfi", asset: "USDC", funding: { source: "wallet", weightPct: 100 } },
        { id: "child_1", kind: "clmm-lp", dex: "orca", baseAsset: "PAXG", quoteAsset: "USDC", lowerPct: 3, upperPct: 3, funding: { source: "leg", legId: "parent_1", sharePct: 13 } },
      ],
    }).ir!;
    expect(compileStrategyIR(reg1, evidence).spec.mathAudit?.verified).toBe(true);

    const reg4 = zeroRatesInIR(
      validateStrategyIR({
        mode: "strategy",
        locale: "en",
        capital: { amount: 100, denomination: "usd", symbol: "USDC" },
        horizonDays: 1,
        shockRange: { minPct: -10, maxPct: 10 },
        leverageAllowed: false,
        legs: [
          { id: "parent_1", kind: "supply", protocol: "kamino", asset: "SOL", funding: { source: "wallet", weightPct: 100 } },
          { id: "child_1", kind: "spot", asset: "SOL", funding: { source: "leg", legId: "parent_1", sharePct: 10 } },
        ],
      }).ir!,
    );
    const comp4 = compileStrategyIR(reg4, evidence);
    const ev4 = evaluateGenUiApp(comp4.spec, zeroRateAndShockInputs(comp4.spec), buildGenUiMarketContext(comp4.primary.pool));
    expect(Math.abs(ev4.computed.netEquityUsd - ev4.scope.capitalUsd)).toBeLessThanOrEqual(1e-4);
  });

  // Permanent regressions for Review Bugs #11, #12, #13 (Long leg IDs, slider bounds, 10-leg compaction & 11-leg non-frozen shockPct)
  it("Regressions #11-#13: 30-36 char leg IDs, slider bounds across CLMM/Supply/Stake/Borrow, 10-leg <=60 compaction & 11-wallet-leg shockPct", () => {
    // Long leg IDs (35-36 chars) sharing long prefix must compile with mathAudit.verified === true
    const longIr = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 10_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      leverageAllowed: true,
      legs: [
        { id: "kamino_sol_collateral_position_alpha", kind: "supply", protocol: "kamino", asset: "SOL", aprPct: 45, funding: { source: "wallet", weightPct: 25 } },
        { id: "kamino_sol_collateral_position_bravo", kind: "supply", protocol: "marginfi", asset: "SOL", aprPct: 45, funding: { source: "wallet", weightPct: 25 } },
        { id: "kamino_usdc_borrow_position_beta_01", kind: "borrow", protocol: "kamino", collateralLegId: "kamino_sol_collateral_position_alpha", borrowAsset: "USDC", ltvPct: 40, borrowAprPct: 40 },
        { id: "kamino_usdc_borrow_position_beta_02", kind: "borrow", protocol: "marginfi", collateralLegId: "kamino_sol_collateral_position_bravo", borrowAsset: "USDT", ltvPct: 30, borrowAprPct: 38 },
        { id: "orca_dca_accumulation_tranche_delta", kind: "dca", asset: "WIF", tranches: [{ weightPct: 100, triggerDropPct: 0 }], funding: { source: "wallet", weightPct: 50 } },
      ],
    }).ir!;
    const compLong = compileStrategyIR(longIr, evidence);
    expect(compLong.spec.mathAudit?.verified, `Long ID errors: ${(compLong.spec.mathAudit?.hardErrors ?? []).join("; ")}`).toBe(true);

    // Extreme valid slider defaults (CLMM sym 85%/2%, stake 25%, borrow liqThresh 10%)
    for (const raw of [
      { mode: "strategy", locale: "en", capital: { amount: 1000, denomination: "usd", symbol: "USDC" }, leverageAllowed: false, legs: [{ id: "lp1", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 85, upperPct: 85, funding: { source: "wallet", weightPct: 100 } }] },
      { mode: "strategy", locale: "en", capital: { amount: 1000, denomination: "usd", symbol: "USDC" }, leverageAllowed: false, legs: [{ id: "lp1", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 2, upperPct: 2, funding: { source: "wallet", weightPct: 100 } }] },
      { mode: "strategy", locale: "en", capital: { amount: 1000, denomination: "usd", symbol: "USDC" }, leverageAllowed: false, legs: [{ id: "st1", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", apyPct: 25, funding: { source: "wallet", weightPct: 100 } }] },
      { mode: "strategy", locale: "en", capital: { amount: 1000, denomination: "usd", symbol: "USDC" }, leverageAllowed: true, legs: [{ id: "c1", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 100 } }, { id: "b1", kind: "borrow", protocol: "kamino", collateralLegId: "c1", borrowAsset: "USDC", ltvPct: 5, liquidationThresholdPct: 10 }] },
    ]) {
      const c = compileStrategyIR(validateStrategyIR(raw).ir!, evidence);
      expect(c.spec.mathAudit?.verified).toBe(true);
      for (const inp of c.spec.inputs) {
        expect(inp.defaultValue).toBeGreaterThanOrEqual(inp.min);
        expect(inp.defaultValue).toBeLessThanOrEqual(inp.max);
      }
    }

    // 11 wallet legs + horizonDays must NEVER freeze shockPct
    const legs11 = Array.from({ length: 11 }, (_, i) =>
      i === 0
        ? { id: "sup_1", kind: "supply" as const, protocol: "kamino" as const, asset: "SOL", funding: { source: "wallet" as const, weightPct: 10 } }
        : { id: `leg_${i + 1}`, kind: "spot" as const, asset: "SOL", funding: { source: "wallet" as const, weightPct: 10 } },
    );
    const comp11 = compileStrategyIR(
      validateStrategyIR({ mode: "strategy", locale: "en", capital: { amount: 100_000, denomination: "usd", symbol: "USDC" }, horizonDays: 30, leverageAllowed: false, legs: legs11 }).ir!,
      evidence,
    );
    expect(comp11.spec.mathAudit?.verified).toBe(true);
    expect(comp11.spec.inputs.some((i) => i.key === "shockPct")).toBe(true);

    // 10-leg heavy mixed IR must compact to <= 60 computed vars and verify 100%
    const compHeavy = compileStrategyIR(
      validateStrategyIR({
        mode: "strategy",
        locale: "en",
        capital: { amount: 100_000, denomination: "usd", symbol: "USDC" },
        horizonDays: 30,
        leverageAllowed: true,
        legs: [
          { id: "lp1", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 25, funding: { source: "wallet", weightPct: 15 } },
          { id: "lp2", kind: "clmm-lp", dex: "raydium", baseAsset: "WIF", quoteAsset: "USDC", lowerPct: 20, upperPct: 30, funding: { source: "wallet", weightPct: 15 } },
          { id: "lp3", kind: "clmm-lp", dex: "meteora", baseAsset: "PAXG", quoteAsset: "USDC", lowerPct: 10, upperPct: 10, funding: { source: "wallet", weightPct: 15 } },
          { id: "sup1", kind: "supply", protocol: "kamino", asset: "SOL", funding: { source: "wallet", weightPct: 15 } },
          { id: "stk1", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", funding: { source: "wallet", weightPct: 15 } },
          { id: "dca1", kind: "dca", asset: "JUP", tranches: [{ weightPct: 50, triggerDropPct: 0 }, { weightPct: 50, triggerDropPct: -15 }], funding: { source: "wallet", weightPct: 15 } },
          { id: "res1", kind: "reserve", asset: "USDC", funding: { source: "wallet", weightPct: 10 } },
          { id: "bor1", kind: "borrow", protocol: "kamino", collateralLegId: "sup1", borrowAsset: "USDC", ltvPct: 40, borrowAprPct: 8 },
          { id: "bor2", kind: "borrow", protocol: "marginfi", collateralLegId: "stk1", borrowAsset: "USDT", ltvPct: 35, borrowAprPct: 7 },
          { id: "tr1", kind: "conditional-trigger", watchAsset: "SOL", triggerPct: -20, direction: "drop", action: "repay", sourceLegId: "res1", targetLegId: "bor1" },
        ],
      }).ir!,
      evidence,
    );
    expect((compHeavy.spec.computed ?? []).length).toBeLessThanOrEqual(60);
    expect(compHeavy.spec.mathAudit?.verified, `10-leg heavy errors: ${(compHeavy.spec.mathAudit?.hardErrors ?? []).join("; ")}`).toBe(true);
  });
});
