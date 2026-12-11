import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildDcaLadderFallbackSpec,
  buildGenUiMarketContext,
  buildLeverageLpCashflowFallbackSpec,
  evaluateGenUiApp,
  evaluateSafeFormula,
  parseAndNormalizeGenUiAppSpec,
  type GenUiAppSpec,
} from "@/lib/genui-engine";
import {
  humanizeChatSemanticItem,
  humanizeFallbackReason,
} from "@/components/workbench/right/RightAiChatPane";
import type { GatheredEvidence } from "@/lib/genui/types";
import {
  verifyAndAttachMathAudit,
  verifyGenUiSpecMath,
} from "@/lib/harness/math-verifier";
import { computeQuantMath } from "@/lib/harness/quant-calculator";
import {
  MAX_SESSIONS,
  SESSION_TTL_MS,
  clearHarnessSessionsForTest,
  getHarnessSessionCount,
  getOrCreateHarnessSession,
  getSessionSummaryPrompt,
  recordSessionAudit,
  recordSessionCalculation,
  recordSessionEvidence,
} from "@/lib/harness/session-store";
import { compileStrategyIR, validateStrategyIR } from "@/lib/strategy-ir";
import type { SolanaPool } from "@/lib/types";

const MOCK_SOL_POOL: SolanaPool = {
  address: "pool_sol_usdc_harness",
  name: "SOL / USDC",
  baseSymbol: "SOL",
  quoteSymbol: "USDC",
  baseMint: "So11111111111111111111111111111111111111112",
  quoteMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  dexId: "raydium-clmm",
  dexName: "Raydium CLMM",
  priceUsd: 150,
  priceChange24h: 2.5,
  volume24hUsd: 40_000_000,
  reserveUsd: 20_000_000,
  fdvUsd: 80_000_000_000,
  buys24h: 8_000,
  sells24h: 7_500,
  poolCreatedAt: "2024-01-01T00:00:00Z",
  feeTierBps: 25,
  estimatedBaseApr: 48,
  healthScore: 90,
  healthLabel: "Strong",
  isSolPaired: true,
  geckoTerminalUrl: "https://www.geckoterminal.com/solana/pools/pool_sol_usdc_harness",
  jupiterSwapUrl: "https://jup.ag/swap/USDC-SOL",
};

const MOCK_EVIDENCE: GatheredEvidence = {
  pools: [MOCK_SOL_POOL],
  primaryPool: MOCK_SOL_POOL,
  risk: null,
  jupiter: null,
  volatility: null,
};

function makeBaseSpec(overrides: Partial<GenUiAppSpec>): GenUiAppSpec {
  return {
    version: "1.0",
    badge: "Test Micro-App",
    subtitle: "Deterministic AST verification test spec",
    inputs: [
      { key: "capital", label: "Capital", kind: "slider", min: 100, max: 50_000, step: 100, defaultValue: 5_000, unit: "$" },
      { key: "apy", label: "APY", kind: "slider", min: 1, max: 50, step: 1, defaultValue: 12, unit: "%" },
      { key: "years", label: "Years", kind: "slider", min: 1, max: 10, step: 1, defaultValue: 2, unit: "yr" },
    ],
    computed: [
      { key: "finalValue", formula: "capital * pow(1 + apy / 100, years)" },
      { key: "netProfit", formula: "finalValue - capital" },
    ],
    widgets: [
      {
        type: "kpi-grid",
        items: [
          { label: "Final Value", formula: "finalValue", format: "usd" },
          { label: "Net Profit", formula: "netProfit", format: "usd_signed" },
        ],
      },
    ],
    ...overrides,
  };
}

describe("computeQuantMath deterministic financial models", () => {
  it("computes exact two-sided clmm_lp efficiency, smooth monotonic APR, full-range 2x IL, concentrated IL, and shock scenarios", () => {
    const res = computeQuantMath({
      mode: "clmm_lp",
      capitalUsd: 10_000,
      spotPrice: 100,
      lowerPrice: 81,
      upperPrice: 121,
      baseAprPct: 20,
      horizonDays: 365,
      shocksPct: [-30, 0, 40],
    });
    const expectedConc = 2 / (2 - Math.sqrt(0.81) - Math.sqrt(100 / 121));
    expect(res.metrics.capitalEfficiency).toBeCloseTo(expectedConc, 3);
    expect(res.metrics.effectiveAprPct).toBeGreaterThan(15);
    expect(res.metrics.effectiveAprPct).toBeLessThan(260);
    expect(res.metrics.projectedFeesUsd).toBeCloseTo(
      10_000 * (res.metrics.effectiveAprPct / 100),
      0,
    );
    expect(res.metrics.fullRangeIlAt2xPct).toBeCloseTo(-5.72, 2);
    expect(res.metrics.ilAt2xPct).toBeLessThan(res.metrics.fullRangeIlAt2xPct);
    expect(res.scenarios).toHaveLength(3);
    expect(res.scenarios![1].ilPct).toBe(0);
    expect(res.scenarios![1].inRange).toBe(true);

    const highAprSweep = [10, 15, 30, 50].map((r) =>
      computeQuantMath({
        mode: "clmm_lp",
        capitalUsd: 5_000,
        spotPrice: 55,
        rangeMinPct: -r,
        rangeMaxPct: r,
        baseAprPct: 450,
        horizonDays: 30,
      }),
    );
    for (let i = 0; i < highAprSweep.length - 1; i += 1) {
      expect(highAprSweep[i].metrics.effectiveAprPct).toBeGreaterThan(
        highAprSweep[i + 1].metrics.effectiveAprPct,
      );
      expect(highAprSweep[i].metrics.projectedFeesUsd).toBeGreaterThan(
        highAprSweep[i + 1].metrics.projectedFeesUsd,
      );
      expect(highAprSweep[i].metrics.effectiveAprPct).toBeLessThan(260);
    }
  });

  it("computes exact borrow_liquidation Health Factor, Liquidation Price, buffer, and carry", () => {
    const res = computeQuantMath({
      mode: "borrow_liquidation",
      collateralQty: 80,
      collateralPriceUsd: 150,
      debtUsd: 3_000,
      liquidationThreshold: 0.8,
      borrowAprPct: 12,
      yieldAprPct: 40,
      monthlyWithdrawalUsd: 200,
      horizonDays: 90,
      usdToVnd: 25_400,
    });
    expect(res.metrics.collateralUsd).toBe(12_000);
    expect(res.metrics.ltvPct).toBe(25);
    expect(res.metrics.healthFactor).toBeCloseTo(3.2, 4);
    expect(res.metrics.liquidationPriceUsd).toBeCloseTo(46.875, 4);
    expect(res.metrics.safetyDropBufferPct).toBeCloseTo(68.75, 2);
    expect(res.metrics.netCarryUsd).toBeCloseTo(295.89 - 88.77 - 600, 1);
    expect(Math.abs(res.metrics.netCarryVnd - res.metrics.netCarryUsd * 25_400)).toBeLessThan(200);
  });

  it("computes exact dca_vs_savings share accumulation and 6% monthly compounding savings", () => {
    const res = computeQuantMath({
      mode: "dca_vs_savings",
      monthlyContributionUsd: 1_000,
      savingsAprPct: 6,
      priceTrajectory: [100, 50, 100, 200],
    });
    expect(res.metrics.totalInvestedUsd).toBe(4_000);
    expect(res.metrics.totalShares).toBeCloseTo(45, 4);
    expect(res.metrics.averageEntryPriceUsd).toBeCloseTo(88.8889, 3);
    expect(res.metrics.dcaFinalValueUsd).toBe(9_000);
    expect(res.metrics.dcaRoiPct).toBe(125);
    expect(res.metrics.savingsLumpSumFinalUsd).toBeCloseTo(4000 * Math.pow(1.005, 4), 2);
    const expectedRecurring =
      1000 * (Math.pow(1.005, 4) + Math.pow(1.005, 3) + Math.pow(1.005, 2) + 1.005);
    expect(res.metrics.savingsRecurringFinalUsd).toBeCloseTo(expectedRecurring, 2);
  });

  it("computes exact spot_lp_split and rwa_yield closed-form metrics", () => {
    const split = computeQuantMath({
      mode: "spot_lp_split",
      capitalUsd: 10_000,
      spotWeightPct: 60,
      spotPrice: 100,
      tpPct: 30,
      slPct: -20,
      lpAprPct: 45,
      horizonDays: 365,
    });
    expect(split.metrics.spotCapitalUsd).toBe(6_000);
    expect(split.metrics.lpCapitalUsd).toBe(4_000);
    expect(split.metrics.lpFeesUsd).toBe(1_800);
    expect(split.metrics.combinedTpPnlUsd).toBeCloseTo(
      7800 + 4000 * Math.sqrt(1.3) + 1800 - 10_000,
      1,
    );

    const rwa = computeQuantMath({
      mode: "rwa_yield",
      capitalUsd: 20_000,
      rwaWeightPct: 50,
      goldWeightPct: 30,
      usdcWeightPct: 20,
      rwaApyPct: 5.2,
      goldApyPct: 0,
      usdcApyPct: 4.5,
      equityShockPct: -25,
      goldBetaDuringCrash: 0.15,
    });
    expect(rwa.metrics.blendedApyPct).toBeCloseTo(3.5, 2);
    expect(rwa.metrics.annualYieldUsd).toBeCloseTo(700, 2);
    expect(rwa.metrics.stressReturnPct).toBeCloseTo(-13.62, 2);
    expect(rwa.metrics.drawdownSavedUsd).toBeCloseTo(2_275, 1);

    const rwaDefault = computeQuantMath({
      mode: "rwa_yield",
      capitalUsd: 10_000,
      rwaWeightPct: 0,
      goldWeightPct: 100,
      usdcWeightPct: 0,
      equityShockPct: -30,
    });
    expect(rwaDefault.metrics.stressReturnPct).toBeCloseTo(-3.0, 2);
  });
});

describe("verifyGenUiSpecMath physical AST & boundary verifier (0 regex)", () => {
  it("passes 5/5 checks on clean custom specs and built-in fallback specs", () => {
    const cleanAudit = verifyGenUiSpecMath(makeBaseSpec({}), MOCK_SOL_POOL);
    expect(cleanAudit.verified).toBe(true);
    expect(cleanAudit.checksPassed).toBe(5);
    expect(cleanAudit.checksTotal).toBe(5);
    expect(cleanAudit.issues).toEqual([]);
    expect(cleanAudit.boundaryPointsTested).toBeGreaterThanOrEqual(7);
    expect(cleanAudit.engine).toBe("ast-boundary-verifier-v1");

    for (const spec of [
      buildLeverageLpCashflowFallbackSpec(MOCK_SOL_POOL),
      buildDcaLadderFallbackSpec(MOCK_SOL_POOL),
    ]) {
      const attached = verifyAndAttachMathAudit(spec, MOCK_SOL_POOL);
      expect(
        attached.mathAudit?.verified,
        `${spec.badge} issues: ${attached.mathAudit?.issues.join("; ")}`,
      ).toBe(true);
      expect(attached.mathAudit?.checksPassed).toBe(5);
    }
  });

  it("catches divide-by-zero risk, NaN/Infinity overflows, undefined identifiers, and positive IL violations", () => {
    const divZeroSpec = makeBaseSpec({
      inputs: [
        { key: "capital", label: "Capital", kind: "slider", min: 500, max: 10_000, step: 100, defaultValue: 5_000, unit: "$" },
        { key: "months", label: "Months", kind: "slider", min: 0, max: 24, step: 1, defaultValue: 12 },
      ],
      computed: [{ key: "perMonth", formula: "capital / months" }],
      widgets: [{ type: "kpi-grid", items: [{ label: "Monthly", formula: "perMonth", format: "usd" }] }],
    });
    const divZeroAudit = verifyGenUiSpecMath(divZeroSpec, MOCK_SOL_POOL);
    expect(divZeroAudit.verified).toBe(false);
    expect(divZeroAudit.issues.some((i) => i.toLowerCase().includes("division by zero"))).toBe(true);

    const overflowSpec = makeBaseSpec({
      inputs: [{ key: "x", label: "X", kind: "slider", min: -10, max: 1000, step: 10, defaultValue: 10 }],
      computed: [
        { key: "badExp", formula: "exp(x)" },
        { key: "badSqrt", formula: "sqrt(x)" },
      ],
      widgets: [{ type: "kpi-grid", items: [{ label: "Out", formula: "badExp + badSqrt", format: "number" }] }],
    });
    const overflowAudit = verifyGenUiSpecMath(overflowSpec, MOCK_SOL_POOL);
    expect(overflowAudit.verified).toBe(false);
    expect(overflowAudit.issues.length).toBeGreaterThan(0);

    const undefSpec = makeBaseSpec({
      computed: [{ key: "broken", formula: "missingVar * 2" }],
      widgets: [{ type: "kpi-grid", items: [{ label: "Broken", formula: "broken", format: "usd" }] }],
    });
    const undefAudit = verifyGenUiSpecMath(undefSpec, MOCK_SOL_POOL);
    expect(undefAudit.verified).toBe(false);
    expect(undefAudit.issues.some((i) => i.includes("Unknown identifier"))).toBe(true);

    // Positive IL physics violation MUST be rejected
    const badIlSpec = makeBaseSpec({
      computed: [
        { key: "lp_ilUsd", formula: "capital * 0.05" },
      ],
      widgets: [
        { type: "kpi-grid", items: [{ label: "IL", formula: "lp_ilUsd", format: "usd_signed" }] },
      ],
    });
    const badIlAudit = verifyGenUiSpecMath(badIlSpec, MOCK_SOL_POOL);
    expect(badIlAudit.verified).toBe(false);
    expect(badIlAudit.issues.some((i) => i.includes("IL physics violation"))).toBe(true);
  });

  it("auto-normalizes misaligned slider steps (min=7, defaultValue=30, step=7 -> step=1) so DOM slider stays at 30", () => {
    const normalized = parseAndNormalizeGenUiAppSpec({
      badge: "Step Align Test",
      subtitle: "Verifies HTML range slider step alignment",
      inputs: [
        { key: "horizonDays", label: "Kỳ hạn", kind: "slider", min: 7, max: 365, step: 7, defaultValue: 30, unit: "d" },
        { key: "splitPct", label: "Tỷ trọng", kind: "slider", min: 10, max: 100, step: 10, defaultValue: 35, unit: "%" },
        { key: "capital", label: "Vốn", kind: "slider", min: 500, max: 50_000, step: 250, defaultValue: 3_000, unit: "$" },
      ],
      widgets: [{ type: "kpi-grid", items: [{ label: "Capital", formula: "capital", format: "usd" }] }],
    });

    expect(normalized).not.toBeNull();
    const daysInput = normalized!.inputs.find((i) => i.key === "horizonDays")!;
    expect(daysInput.defaultValue).toBe(30);
    expect(daysInput.step).toBe(1);
    expect((daysInput.defaultValue - daysInput.min) % daysInput.step).toBe(0);

    const splitInput = normalized!.inputs.find((i) => i.key === "splitPct")!;
    expect(splitInput.defaultValue).toBe(35);
    expect(splitInput.step).toBe(5);
    expect((splitInput.defaultValue - splitInput.min) % splitInput.step).toBe(0);

    const capInput = normalized!.inputs.find((i) => i.key === "capital")!;
    expect(capInput.step).toBe(250);
    expect(capInput.defaultValue).toBe(3_000);
  });

  it("enforces CLMM range monotonicity (10% -> 15% -> 30% -> 50% strictly decreases effective APR & fees) on compiled StrategyIR", () => {
    const clmmIr = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 5_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -30, maxPct: 40 },
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [
        { id: "lp", kind: "clmm-lp", dex: "raydium", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, poolAprPct: 120, funding: { source: "wallet", weightPct: 100 } },
      ],
    }).ir!;
    const { spec } = compileStrategyIR(clmmIr, MOCK_EVIDENCE);
    expect(spec.mathAudit?.verified).toBe(true);

    const ctx = buildGenUiMarketContext(MOCK_SOL_POOL);
    const sweeps = [10, 15, 30, 50].map((r) => evaluateGenUiApp(spec, { rangePct: r }, ctx));
    for (let i = 0; i < sweeps.length - 1; i += 1) {
      expect(sweeps[i].computed.lp_effApr).toBeGreaterThan(sweeps[i + 1].computed.lp_effApr);
      expect(sweeps[i].computed.lp_feesUsd).toBeGreaterThan(sweeps[i + 1].computed.lp_feesUsd);
    }
    for (const s of sweeps) {
      expect(s.computed.lp_ilUsd).toBeLessThanOrEqual(1e-6);
    }
  });

  it("rejects domain errors (/0, %0, sqrt(<0), log(<=0)) in strict AST mode and verifies strategy-cards weight sum === 100%", () => {
    expect(evaluateSafeFormula("10 / 0", {}, { strict: true }).ok).toBe(false);
    expect(evaluateSafeFormula("10 % 0", {}, { strict: true }).ok).toBe(false);
    expect(evaluateSafeFormula("sqrt(-4)", {}, { strict: true }).ok).toBe(false);
    expect(evaluateSafeFormula("log(0)", {}, { strict: true }).ok).toBe(false);
    expect(evaluateSafeFormula("sqrt(16) + 10 / 2", {}, { strict: true })).toEqual({
      value: 9,
      ok: true,
    });

    const badWeightsSpec = makeBaseSpec({
      widgets: [
        {
          type: "strategy-cards",
          title: "Broken Allocation",
          options: [
            {
              id: "bad",
              tier: "safe",
              name: "Over 100%",
              tagline: "Invalid weights",
              poolsSummary: "SOL/USDC + PAXG",
              lpWeightFormula: "60",
              goldWeightFormula: "40",
              usdcWeightFormula: "30",
              expectedYieldUsdFormula: "capital * 0.05",
              effectiveAprFormula: "12",
              crashLossUsdFormula: "-capital * 0.05",
              withinBudgetFormula: "1",
              swapAmountUsdFormula: "capital * 0.6",
            },
            {
              id: "ok",
              tier: "balanced",
              name: "Balanced",
              tagline: "Valid weights",
              poolsSummary: "SOL/USDC",
              lpWeightFormula: "50",
              goldWeightFormula: "20",
              usdcWeightFormula: "30",
              expectedYieldUsdFormula: "capital * 0.08",
              effectiveAprFormula: "18",
              crashLossUsdFormula: "-capital * 0.08",
              withinBudgetFormula: "1",
              swapAmountUsdFormula: "capital * 0.5",
            },
          ],
        },
      ],
    });
    const badWeightsAudit = verifyGenUiSpecMath(badWeightsSpec, MOCK_SOL_POOL);
    expect(badWeightsAudit.verified).toBe(false);
    expect(badWeightsAudit.issues.some((i) => i.includes("sum to 100%"))).toBe(true);
  });
});

describe("harness session-store & clean UI humanizers", () => {
  afterEach(() => {
    clearHarnessSessionsForTest();
    vi.restoreAllMocks();
  });

  it("persists multi-turn facts, calculations, audits, cumulativeLlmCalls, and enforces TTL + LRU bounds", () => {
    const t0 = 1_700_000_000_000;
    const s1 = getOrCreateHarnessSession("ses_demo_1", t0);
    recordSessionEvidence(
      s1.sessionId,
      { pools: [MOCK_SOL_POOL], primaryPool: MOCK_SOL_POOL, risk: null, jupiter: null, volatility: null },
      t0 + 1_000,
    );
    recordSessionCalculation(s1.sessionId, "borrow_liquidation", "HF 3.2, Liq $46.88", { healthFactor: 3.2 }, t0 + 2_000);
    const audit = verifyGenUiSpecMath(makeBaseSpec({}), MOCK_SOL_POOL);
    const updated = recordSessionAudit(s1.sessionId, audit, 2, t0 + 3_000);

    expect(updated.turnCount).toBe(1);
    expect(updated.cumulativeLlmCalls).toBe(2);
    expect(updated.lastMathAudit?.verified).toBe(true);

    const promptBlock = getSessionSummaryPrompt(updated);
    expect(promptBlock).toContain("SOL/USDC");
    expect(promptBlock).toContain("HF 3.2");
    expect(promptBlock).toContain("verified=true");

    const renewed = getOrCreateHarnessSession("ses_demo_1", t0 + SESSION_TTL_MS + 10_000);
    expect(renewed.turnCount).toBe(0);
    expect(renewed.cumulativeLlmCalls).toBe(0);

    clearHarnessSessionsForTest();
    for (let i = 0; i < MAX_SESSIONS + 25; i += 1) {
      getOrCreateHarnessSession(`ses_lru_${i}`, t0 + i * 10);
    }
    expect(getHarnessSessionCount()).toBe(MAX_SESSIONS);
  });

  it("humanizes all fallback reason codes and semantic diagnostic keys without leaking raw debug strings or camelCase", () => {
    const rawReasons = [
      "math-audit-failed",
      "math_audit_failed",
      "semantic-mismatch",
      "semantic_fidelity_failed",
      "routing_rejected",
      "no_api_key",
      "llm_unavailable",
      "timeout",
      "rate_limit",
      "api_error",
      "truncated",
      "json_parse",
      "schema_invalid",
      "unknown_internal_code",
    ];
    for (const code of rawReasons) {
      for (const loc of ["vi", "en"] as const) {
        const humanized = humanizeFallbackReason(code, loc);
        expect(humanized, `Empty humanization for ${code} (${loc})`).toBeTruthy();
        expect(humanized).not.toContain(code);
        expect(humanized).not.toMatch(/math-audit-failed|semantic-mismatch|routing_rejected|schema_invalid/i);
      }
    }
    expect(humanizeFallbackReason("deterministic-fast-path", "vi")).toBeNull();

    expect(humanizeChatSemanticItem("reserveBuffer (20% USDC)", "vi")).toBe("Dự phòng USDC (20% USDC)");
    expect(humanizeChatSemanticItem("reserveBuffer (20% USDC)", "en")).toBe("USDC Reserve (20% USDC)");
    expect(humanizeChatSemanticItem("allocationSplit (LP 40%)", "vi")).toBe("Tỷ trọng phân bổ nhánh (LP 40%)");
    expect(humanizeChatSemanticItem("allocationSplit (LP 40%)", "en")).toBe("Branch Allocation Split (LP 40%)");
    expect(humanizeChatSemanticItem("branchAllocations (3 legs)", "vi")).toBe("Phân bổ các nhánh (3 nhánh)");
    expect(humanizeChatSemanticItem("asset:PAXG", "vi")).toBe("Tài sản PAXG");
    expect(humanizeChatSemanticItem("asset:PAXG", "en")).toBe("Asset PAXG");
    expect(humanizeChatSemanticItem("capital ($20,000)", "vi")).toBe("Vốn ($20,000)");
    expect(humanizeChatSemanticItem("swapSharePct (50%)", "vi")).toBe("Tỷ lệ hoán đổi (50%)");
    expect(humanizeChatSemanticItem("futureCustomMetric (10%)", "en")).toBe("Future Custom Metric (10%)");
  });
});
