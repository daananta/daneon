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
          if (expectedUnit && capKey !== "JITOSOL") {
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
});
