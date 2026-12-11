import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { buildGenUiMarketContext, evaluateGenUiApp } from "@/lib/genui-engine";
import { computeClmmSmoothEffectiveApr } from "@/lib/harness/quant-calculator";
import {
  compileStrategyIR,
  isLossBudgetMode,
  recompileGenUiSpecForLocale,
  validateStrategyIR,
} from "@/lib/strategy-ir";
import {
  arbAnyValidStrategyIR,
  arbDex,
  arbLocale,
  arbSingleBranchIR,
  arbVolatileAsset,
  ASSET_PRICES_USD,
  defaultInputs,
  makeEvidence,
} from "./helpers/pbt-strategy-ir-arbs";
import { buildFallbackMultiPoolScan, resolvePrimaryAssetBinding } from "@/lib/strategy-ir/plan-helpers";

describe("Layer 1B PBT — CLMM V3 Physics, Loss-Budget Cap, Validator Fuzzing & 0ms Locale SSOT", () => {
  const evidence = makeEvidence();

  // =========================================================================
  // Invariant 3: CLMM V3 Physics & Monotonicity
  // =========================================================================
  it("PBT-1.3: CLMM V3 IL <= 0 (Jensen), Monotonic effApr as range widens, 0 NaN/Infinity/div0 across random points & slider corners", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 85 }),
        fc.integer({ min: 2, max: 200 }),
        fc.integer({ min: 1, max: 40 }),
        fc.double({ min: -90, max: 300, noNaN: true, noDefaultInfinity: true }).map((n) => Number(n.toFixed(2))),
        fc.double({ min: 0, max: 250, noNaN: true, noDefaultInfinity: true }).map((n) => Number(n.toFixed(1))),
        fc.integer({ min: 1, max: 365 }),
        arbDex,
        arbVolatileAsset,
        fc.constantFrom("USDC", "USDT", "SOL"),
        (lowerPct, upperPct, widenDelta, shockPct, poolAprPct, horizonDays, dex, baseAsset, rawQuote) => {
          const quoteAsset = rawQuote.toUpperCase() === baseAsset.toUpperCase() ? "USDC" : rawQuote;
          const ir = validateStrategyIR({
            mode: "strategy",
            locale: "en",
            capital: { amount: 10_000, denomination: "usd", symbol: "USDC" },
            horizonDays,
            shockRange: { minPct: -90, maxPct: 300 },
            leverageAllowed: false,
            legs: [
              {
                id: "lp1",
                kind: "clmm-lp",
                dex,
                baseAsset,
                quoteAsset,
                lowerPct,
                upperPct,
                poolAprPct,
                funding: { source: "wallet", weightPct: 100 },
              },
            ],
          }).ir!;

          const compiled = compileStrategyIR(ir, evidence);
          const spec = compiled.spec;
          expect(spec.mathAudit?.verified, `mathAudit failed: ${(spec.mathAudit?.hardErrors ?? []).join("; ")}`).toBe(true);

          const mkt = buildGenUiMarketContext(compiled.primary.pool);
          const base = defaultInputs(spec);

          const ev = evaluateGenUiApp(spec, { ...base, shockPct }, mkt);
          expect(ev.formulaErrors).toEqual([]);
          expect(ev.domainWarnings).toEqual([]);
          for (const [k, v] of Object.entries(ev.computed)) {
            expect(Number.isFinite(v), `computed.${k} is not finite: ${v}`).toBe(true);
          }

          expect(ev.computed.lp1_ilUsd).toBeLessThanOrEqual(0);
          expect(ev.computed.lp1_feesUsd).toBeGreaterThanOrEqual(0);
          expect(ev.computed.lp1_totalVal).toBeGreaterThanOrEqual(0);

          // Strict monotonicity of smooth effective APR as bounds widen
          const widerLower = Math.min(85, lowerPct + widenDelta);
          const widerUpper = Math.min(200, upperPct + widenDelta);
          const narrowApr = computeClmmSmoothEffectiveApr({
            spotPrice: 100,
            lowerPrice: 100 * (1 - lowerPct / 100),
            upperPrice: 100 * (1 + upperPct / 100),
            baseAprPct: poolAprPct,
          }).effectiveAprPct;
          const wideApr = computeClmmSmoothEffectiveApr({
            spotPrice: 100,
            lowerPrice: 100 * (1 - widerLower / 100),
            upperPrice: 100 * (1 + widerUpper / 100),
            baseAprPct: poolAprPct,
          }).effectiveAprPct;

          expect(Number.isFinite(narrowApr)).toBe(true);
          expect(Number.isFinite(wideApr)).toBe(true);
          expect(wideApr).toBeLessThanOrEqual(narrowApr + 1e-12);
          if (poolAprPct > 0 && (widerLower > lowerPct || widerUpper > upperPct) && lowerPct >= 5 && upperPct >= 5) {
            expect(wideApr).toBeLessThan(narrowApr);
          }

          const isSym = Math.abs(lowerPct - upperPct) < 0.5;
          const evWide = evaluateGenUiApp(
            spec,
            isSym
              ? { ...base, rangePct: Math.min(85, lowerPct + widenDelta), shockPct: 0 }
              : {
                  ...base,
                  lowerRangePct: Math.min(85, lowerPct + widenDelta),
                  upperRangePct: Math.min(200, upperPct + widenDelta),
                  shockPct: 0,
                },
            mkt,
          );
          expect(evWide.formulaErrors).toEqual([]);
          expect(evWide.computed.lp1_effApr).toBeLessThanOrEqual(ev.computed.lp1_effApr + 1e-9);

          // Verify ALL min/max AND mixed slider corners (e.g. min shock + max range, max shock + min range)
          const allMin: Record<string, number> = {};
          const allMax: Record<string, number> = {};
          for (const inp of spec.inputs) {
            allMin[inp.key] = inp.min;
            allMax[inp.key] = inp.max;
          }
          const mixedShockMin = { ...allMax, shockPct: allMin.shockPct };
          const mixedShockMax = { ...allMin, shockPct: allMax.shockPct };
          for (const vec of [allMin, allMax, mixedShockMin, mixedShockMax]) {
            const cornerEv = evaluateGenUiApp(spec, vec, mkt);
            expect(cornerEv.formulaErrors).toEqual([]);
            expect(cornerEv.domainWarnings).toEqual([]);
            expect(cornerEv.computed.lp1_ilUsd).toBeLessThanOrEqual(0);
            for (const v of Object.values(cornerEv.computed)) {
              expect(Number.isFinite(v)).toBe(true);
            }
          }
        },
      ),
      { seed: 2026121103, numRuns: 100 },
    );
  }, 15_000);

  // =========================================================================
  // Invariant 4: Loss-Budget Constraint (maxLossUsd) — USD & Token + Slider Drag
  // =========================================================================
  it("PBT-1.4: Loss-Budget Mode — all 3 options sum to exact 100% and |crashLossUsd| <= maxLossUsd across USD/token capital & slider drags", () => {
    fc.assert(
      fc.property(
        arbLocale,
        fc.oneof(
          fc.record({ amount: fc.integer({ min: 500, max: 500_000 }), denomination: fc.constant<"usd">("usd"), symbol: fc.constant("USDC") }),
          fc.record({
            amount: fc.double({ min: 5, max: 5_000, noNaN: true, noDefaultInfinity: true }).map((n) => Number(n.toFixed(2))),
            denomination: fc.constant<"token">("token"),
            symbol: fc.constantFrom("SOL", "PAXG", "WIF", "JUP"),
          }),
        ),
        fc.integer({ min: 10, max: 100_000 }),
        fc.integer({ min: -95, max: -5 }),
        fc.integer({ min: 7, max: 180 }),
        fc.integer({ min: 0, max: 80 }),
        fc.double({ min: 0.2, max: 2.5, noNaN: true, noDefaultInfinity: true }),
        (locale, capital, maxLossRaw, crashShockPct, horizonDays, goldShareOfHedgePct, budgetScale) => {
          const unitPx = ASSET_PRICES_USD[capital.symbol.toUpperCase()] ?? 1;
          const approxCapUsd = capital.denomination === "usd" ? capital.amount : capital.amount * unitPx;
          const maxLossUsd = Math.min(maxLossRaw, Math.max(10, Math.floor(Math.max(500, approxCapUsd) * 0.45)));
          const validated = validateStrategyIR({
            mode: "strategy",
            locale,
            capital,
            horizonDays,
            maxLossUsd,
            crashShockPct,
            leverageAllowed: false,
            legs: [],
          });
          expect(validated.ok).toBe(true);
          const ir = validated.ir!;
          expect(isLossBudgetMode(ir)).toBe(true);

          const compiled = compileStrategyIR(ir, evidence);
          const spec = compiled.spec;
          expect(spec.mathAudit?.verified, `mathAudit failed: ${(spec.mathAudit?.hardErrors ?? []).join("; ")}`).toBe(true);

          const mkt = buildGenUiMarketContext(compiled.primary.pool);
          const base = defaultInputs(spec);
          expect(base.maxLossBudgetUsd).toBeLessThanOrEqual(maxLossUsd + 1);

          const budgetSlider = spec.inputs.find((i) => i.key === "maxLossBudgetUsd")!;
          const draggedBudget = Math.min(
            budgetSlider.max,
            Math.max(budgetSlider.min, Math.round(base.maxLossBudgetUsd * budgetScale)),
          );
          const ev = evaluateGenUiApp(
            spec,
            { ...base, maxLossBudgetUsd: draggedBudget, goldShareOfHedgePct },
            mkt,
          );

          expect(ev.formulaErrors).toEqual([]);
          expect(ev.domainWarnings).toEqual([]);

          const cards = ev.widgets.find((w) => w.type === "strategy-cards");
          expect(cards).toBeDefined();
          if (cards && cards.type === "strategy-cards") {
            expect(cards.crashShockPct).toBe(Math.round(crashShockPct));
            expect(cards.options.length).toBe(3);
            for (const opt of cards.options) {
              expect(opt.lpWeightPct + opt.goldWeightPct + opt.usdcWeightPct).toBe(100);
              expect(opt.lpWeightPct).toBeGreaterThanOrEqual(0);
              expect(opt.goldWeightPct).toBeGreaterThanOrEqual(0);
              expect(opt.usdcWeightPct).toBeGreaterThanOrEqual(0);
              expect(opt.crashLossUsd).toBeLessThanOrEqual(0.01);
              expect(Math.abs(opt.crashLossUsd)).toBeLessThanOrEqual(draggedBudget + 0.01);
              expect(opt.withinBudget).toBe(true);
            }
          }
          // Verify zero self-swaps in loss-budget execution plan (e.g. PAXG capital must hold PAXG, never swap PAXG->PAXG)
          for (const st of spec.executionSteps ?? []) {
            if (st.action === "swap") {
              expect(st.inputSymbol.toUpperCase()).not.toBe(st.outputSymbol.toUpperCase());
            }
          }
        },
      ),
      { seed: 2026121104, numRuns: 120 },
    );
  }, 15_000);

  // =========================================================================
  // Fuzzing validateStrategyIR with malformed & invalid domain graphs
  // =========================================================================
  it("PBT-1.7: validateStrategyIR never throws on arbitrary payloads and rejects every invalid graph class", () => {
    const arbInvalidDomainIR = fc.oneof(
      arbSingleBranchIR.map((ir) => {
        const legs = ir.legs ?? [];
        return { ...ir, legs: [...legs, legs[0]] };
      }),
      arbSingleBranchIR.map((ir) => {
        const legs = ir.legs ?? [];
        return { ...ir, legs: [{ ...legs[0], id: "wallet_root" }] };
      }),
      fc.integer({ min: 70, max: 90 }).map((thresh) => ({
        mode: "strategy",
        locale: "en",
        capital: { amount: 1000, denomination: "usd", symbol: "USDC" },
        leverageAllowed: true,
        legs: [
          { id: "c1", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 100 } },
          {
            id: "b1",
            kind: "borrow",
            protocol: "kamino",
            collateralLegId: "c1",
            borrowAsset: "USDC",
            ltvPct: thresh,
            liquidationThresholdPct: thresh,
          },
        ],
      })),
      arbVolatileAsset.map((sym) => ({
        mode: "strategy",
        locale: "en",
        capital: { amount: 1000, denomination: "usd", symbol: "USDC" },
        legs: [
          {
            id: "lp1",
            kind: "clmm-lp",
            dex: "orca",
            baseAsset: sym,
            quoteAsset: sym,
            lowerPct: 15,
            upperPct: 15,
            funding: { source: "wallet", weightPct: 100 },
          },
        ],
      })),
      fc.constant({
        mode: "strategy",
        locale: "en",
        capital: { amount: 1000, denomination: "usd", symbol: "USDC" },
        legs: [
          { id: "a", kind: "spot", asset: "SOL", funding: { source: "leg", legId: "b", sharePct: 50 } },
          { id: "b", kind: "spot", asset: "PAXG", funding: { source: "leg", legId: "a", sharePct: 50 } },
        ],
      }),
      fc.constant({
        mode: "strategy",
        locale: "en",
        capital: { amount: 1000, denomination: "usd", symbol: "USDC" },
        legs: [
          { id: "a", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 100 } },
          { id: "b", kind: "spot", asset: "PAXG", funding: { source: "leg", legId: "a", sharePct: 60 } },
          { id: "c", kind: "spot", asset: "WIF", funding: { source: "leg", legId: "a", sharePct: 50 } },
        ],
      }),
      fc.constant({
        mode: "strategy",
        locale: "en",
        capital: { amount: 1000, denomination: "usd", symbol: "USDC" },
        shockRange: { minPct: 20, maxPct: -10 },
        legs: [{ id: "a", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 100 } }],
      }),
      fc.constant({
        mode: "compare",
        locale: "en",
        capital: { amount: 0, denomination: "usd", symbol: "USDC" },
        compareSymbols: ["SOL", "USDC"],
        legs: [],
      }),
    );

    fc.assert(
      fc.property(arbInvalidDomainIR, (bad) => {
        const res = validateStrategyIR(bad);
        expect(res.ok).toBe(false);
        expect(res.errors.length).toBeGreaterThan(0);
      }),
      { seed: 2026121110, numRuns: 150 },
    );

    fc.assert(
      fc.property(fc.anything(), (noise) => {
        const res = validateStrategyIR(noise);
        expect(typeof res.ok).toBe("boolean");
        expect(Array.isArray(res.errors)).toBe(true);
      }),
      { seed: 2026121111, numRuns: 200 },
    );
  });

  // =========================================================================
  // 0ms Locale SSOT invariance
  // =========================================================================
  it("PBT-1.9: recompileGenUiSpecForLocale EN <-> VI preserves input keys, mathAudit.verified, and exact numeric outputs", () => {
    fc.assert(
      fc.property(arbAnyValidStrategyIR, (rawIr) => {
        const ir = validateStrategyIR(rawIr).ir!;
        const compiled = compileStrategyIR(ir, evidence);
        const otherLocale: "en" | "vi" = ir.locale === "vi" ? "en" : "vi";
        const flipped = recompileGenUiSpecForLocale(compiled.spec, otherLocale);

        expect(flipped.recompiled).toBe(true);
        expect(flipped.spec.mathAudit?.verified).toBe(true);
        expect(flipped.spec.inputs.map((i) => i.key)).toEqual(compiled.spec.inputs.map((i) => i.key));

        const mkt = buildGenUiMarketContext(compiled.primary.pool);
        const inputs = defaultInputs(compiled.spec);
        const evOrig = evaluateGenUiApp(compiled.spec, inputs, mkt);
        const evFlip = evaluateGenUiApp(flipped.spec, inputs, mkt);
        expect(Math.abs(evOrig.computed.netEquityUsd - evFlip.computed.netEquityUsd)).toBeLessThanOrEqual(1e-6);
        expect(Math.abs(evOrig.computed.totalDebtUsd - evFlip.computed.totalDebtUsd)).toBeLessThanOrEqual(1e-6);
      }),
      { seed: 2026121113, numRuns: 50 },
    );
  }, 15_000);

  // Permanent shrunk counterexample regressions (Bugs #9 & #10)
  it("Regressions #9 & #10: Loss-budget respects small maxLossUsd < $50 AND EN <-> VI locale recompile preserves jitoSOL capital valuation", () => {
    const ir = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 5, denomination: "token", symbol: "SOL" },
      horizonDays: 7,
      maxLossUsd: 10,
      crashShockPct: -5,
      leverageAllowed: false,
      legs: [],
    }).ir!;
    const compiled = compileStrategyIR(ir, evidence);
    expect(compiled.spec.mathAudit?.verified).toBe(true);
    const budgetInput = compiled.spec.inputs.find((i) => i.key === "maxLossBudgetUsd")!;
    expect(budgetInput.defaultValue).toBe(10);
    expect(budgetInput.min).toBeLessThanOrEqual(10);
    const ev = evaluateGenUiApp(compiled.spec, defaultInputs(compiled.spec), buildGenUiMarketContext(compiled.primary.pool));
    const cards = ev.widgets.find((w) => w.type === "strategy-cards");
    expect(cards?.type).toBe("strategy-cards");
    if (cards && cards.type === "strategy-cards") {
      for (const opt of cards.options) {
        expect(opt.lpWeightPct + opt.goldWeightPct + opt.usdcWeightPct).toBe(100);
        expect(Math.abs(opt.crashLossUsd)).toBeLessThanOrEqual(10.01);
        expect(opt.withinBudget).toBe(true);
      }
    }

    // Regression #10 (Bug #10, seed 2026121113): jitoSOL capital with non-SOL primary (WIF) must keep exact equity across EN <-> VI recompile
    const reg10 = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 0.5, denomination: "token", symbol: "jitoSOL" },
      horizonDays: 1,
      shockRange: { minPct: -10, maxPct: 10 },
      leverageAllowed: false,
      legs: [
        { id: "w_1", kind: "dca", asset: "WIF", tranches: [{ weightPct: 10, triggerDropPct: 0 }], funding: { source: "wallet", weightPct: 5 } },
        { id: "w_2", kind: "supply", protocol: "kamino", asset: "SOL", funding: { source: "wallet", weightPct: 5 } },
      ],
    }).ir!;
    const comp10 = compileStrategyIR(reg10, evidence);
    const flipped10 = recompileGenUiSpecForLocale(comp10.spec, "vi");
    expect(flipped10.recompiled).toBe(true);
    const mkt10 = buildGenUiMarketContext(comp10.primary.pool);
    const in10 = defaultInputs(comp10.spec);
    const evOrig10 = evaluateGenUiApp(comp10.spec, in10, mkt10);
    const evFlip10 = evaluateGenUiApp(flipped10.spec, in10, mkt10);
    expect(Math.abs(evOrig10.computed.netEquityUsd - evFlip10.computed.netEquityUsd)).toBeLessThanOrEqual(1e-6);
  });

  // Permanent regressions for Review Bugs #16, #17, #18 (Loss-budget extreme -90% crash, non-SOL token scan pricing, PAXG hold & crypto/crypto WIF/SOL CLMM quote shock)
  it("Regressions #16-#18: Loss-budget -90% crash cap, WIF capital pricing under SOL scan, PAXG no self-swap & WIF/SOL CLMM quote shock", () => {
    // 16A: Extreme -90% crashShockPct must NOT be clamped to -75% and must hold loss <= maxLossUsd at -90%
    const ir90 = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 10_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      maxLossUsd: 2_500,
      crashShockPct: -90,
      leverageAllowed: false,
      legs: [],
    }).ir!;
    const comp90 = compileStrategyIR(ir90, evidence);
    const ev90 = evaluateGenUiApp(comp90.spec, { ...defaultInputs(comp90.spec), goldShareOfHedgePct: 0 }, buildGenUiMarketContext(comp90.primary.pool));
    const cards90 = ev90.widgets.find((w) => w.type === "strategy-cards");
    expect(cards90?.type === "strategy-cards" && cards90.crashShockPct).toBe(-90);
    expect(Math.abs(ev90.computed.aggCrashLossUsd)).toBeLessThanOrEqual(2_500.01);
    expect(Math.abs(ev90.computed.aggShockPnl)).toBeLessThanOrEqual(2_500.01);

    // 16B: WIF token capital under a pre-populated SOL multiPoolScan must price WIF at $0.68 ($1,360), not SOL $142.5
    const solPrimary = resolvePrimaryAssetBinding(
      validateStrategyIR({ mode: "strategy", locale: "en", capital: { amount: 1000, denomination: "usd", symbol: "USDC" }, leverageAllowed: false, legs: [{ id: "a", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 100 } }] }).ir!,
      evidence,
    );
    const scan = buildFallbackMultiPoolScan(solPrimary, evidence);
    const irWif = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 2_000, denomination: "token", symbol: "WIF" },
      horizonDays: 30,
      maxLossUsd: 100,
      crashShockPct: -30,
      leverageAllowed: false,
      legs: [],
    }).ir!;
    const compWif = compileStrategyIR(irWif, { ...evidence, multiPoolScan: scan });
    expect(compWif.spec.inputs.find((i) => i.key === "capitalUsd")?.defaultValue).toBe(1360);

    // 17: PAXG capital in loss-budget holds PAXG directly (never emits swap PAXG -> PAXG)
    const irPaxg = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 10, denomination: "token", symbol: "PAXG" },
      horizonDays: 30,
      maxLossUsd: 1_000,
      crashShockPct: -30,
      leverageAllowed: false,
      legs: [],
    }).ir!;
    const compPaxg = compileStrategyIR(irPaxg, evidence);
    const goldStep = compPaxg.spec.executionSteps?.find((s) => s.id === "step_gold_shield");
    expect(goldStep?.action).toBe("hold");

    // 18: Non-stable quoteAsset CLMM (WIF/SOL) applies BOTH base & quote shock (IL <= 0 & realistic crash valuation)
    const irWifSol = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 10_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -60, maxPct: 60 },
      leverageAllowed: false,
      legs: [{ id: "lp_ws", kind: "clmm-lp", dex: "orca", baseAsset: "WIF", quoteAsset: "SOL", lowerPct: 20, upperPct: 20, poolAprPct: 0, funding: { source: "wallet", weightPct: 100 } }],
    }).ir!;
    const compWs = compileStrategyIR(irWifSol, evidence);
    expect(compWs.spec.mathAudit?.verified).toBe(true);
    const evWs = evaluateGenUiApp(compWs.spec, { ...defaultInputs(compWs.spec), shockPct: -50 }, buildGenUiMarketContext(compWs.primary.pool));
    expect(evWs.computed.lp_ws_ilUsd).toBeLessThanOrEqual(0);
    expect(evWs.computed.lp_ws_lpNoFee).toBeLessThan(6_000);
    expect(evWs.computed.lp_ws_lpNoFee).toBeGreaterThan(4_500);
  });
});
