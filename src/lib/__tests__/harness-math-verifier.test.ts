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
import { runAgentGenUi } from "@/lib/agent-genui";
import { buildComposableDeFiChainSpec } from "@/lib/genui/composable-chain";
import { classifyPromptIntent, resolveIntentWithMarketPrices } from "@/lib/genui/intent";
import {
  MAX_LLM_CALLS_PER_TURN,
  PLANNER_SYSTEM_PROMPT,
  buildBoardSummary,
  callDeepSeekCompletion,
  runLlmReActPlanner,
} from "@/lib/genui/llm-planner";
import {
  buildClmmLpVsHodlSpec,
  buildWalletPortfolioStressSpec,
  detectBespokeGenUiFallback,
} from "@/lib/genui/presets";
import { AgentToolRunner } from "@/lib/genui/tools";
import { LlmActionPlanSchema } from "@/lib/genui/types";
import {
  verifyAndAttachMathAudit,
  verifyGenUiSpecMath,
} from "@/lib/harness/math-verifier";
import { computeQuantMath } from "@/lib/harness/quant-calculator";
import { verifySpecSemanticFidelity } from "@/lib/harness/semantic-fidelity";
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
    // p0=100, pa=81, pb=121 -> exact two-sided V3 conc = 2 / (2 - 0.9 - 10/11) ~= 10.4762x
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
    // Exact full-range 2x IL = (2*sqrt(2)/3 - 1)*100 = -5.72%
    expect(res.metrics.fullRangeIlAt2xPct).toBeCloseTo(-5.72, 2);
    // Concentrated IL at 2x move is strictly worse (more negative) than full-range -5.72%
    expect(res.metrics.ilAt2xPct).toBeLessThan(res.metrics.fullRangeIlAt2xPct);
    expect(res.scenarios).toHaveLength(3);
    expect(res.scenarios![1].ilPct).toBe(0);
    expect(res.scenarios![1].inRange).toBe(true);

    // Monotonicity sweep on extreme 450% pool APR across +-10% -> +-15% -> +-30% -> +-50%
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
    // 80 SOL @ $150 = $12,000 collateral, $3,000 debt, 80% LT -> HF = (12000*0.8)/3000 = 3.2
    // Liq price = 3000 / (80 * 0.8) = $46.875; safety buffer = (150 - 46.875)/150 = 68.75%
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
    // 90d yield = 3000*0.4*(90/365)=295.89, borrow = 3000*0.12*(90/365)=88.77, living = 600
    expect(res.metrics.netCarryUsd).toBeCloseTo(295.89 - 88.77 - 600, 1);
    expect(Math.abs(res.metrics.netCarryVnd - res.metrics.netCarryUsd * 25_400)).toBeLessThan(200);
  });

  it("computes exact dca_vs_savings share accumulation and 6% monthly compounding savings", () => {
    // $1,000/month across prices [100, 50, 100, 200] -> shares = 10 + 20 + 10 + 5 = 45
    // Total invested = $4,000, avg entry = 4000/45 = $88.8889, final value = 45 * 200 = $9,000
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
    // Exact lump sum 4000 * (1 + 0.06/12)^4 = 4080.60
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
    // TP: spot=6000*1.3=7800, lp=4000*sqrt(1.3)+1800=6360.70 -> combined=14160.70, pnl=+4160.70
    expect(split.metrics.combinedTpPnlUsd).toBeCloseTo(7800 + 4000 * Math.sqrt(1.3) + 1800 - 10_000, 1);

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
    // Blended APY = 0.5*5.2 + 0.3*0 + 0.2*4.5 = 3.5% -> $700/yr
    expect(rwa.metrics.blendedApyPct).toBeCloseTo(3.5, 2);
    expect(rwa.metrics.annualYieldUsd).toBeCloseTo(700, 2);
    // Unified finance beta: gold drops -25 * 0.15 = -3.75% -> stressReturn = 0.5*(-25) + 0.3*(-3.75) = -13.625%
    // stressPortfolioPnl = -$2,725 vs unhedged -$5,000 -> drawdownSavedUsd = +$2,275
    expect(rwa.metrics.stressReturnPct).toBeCloseTo(-13.62, 2);
    expect(rwa.metrics.drawdownSavedUsd).toBeCloseTo(2_275, 1);

    // Default PAXG crash beta (+0.10) matches quant.ts & presets.ts (-3.0% at -30% crash)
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

describe("verifyGenUiSpecMath 5-stage AST & boundary verifier", () => {
  it("passes 5/5 checks on clean custom specs and all built-in fallback specs", () => {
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
      buildWalletPortfolioStressSpec(MOCK_SOL_POOL, 25_000),
    ]) {
      const attached = verifyAndAttachMathAudit(spec, MOCK_SOL_POOL);
      expect(attached.mathAudit?.verified, `${spec.badge} issues: ${attached.mathAudit?.issues.join("; ")}`).toBe(true);
      expect(attached.mathAudit?.checksPassed).toBe(5);
    }
  });

  it("catches %-scale multiplication trap (capital * apy without / 100)", () => {
    const buggy = makeBaseSpec({
      computed: [{ key: "annualYield", formula: "capital * apy" }],
      widgets: [{ type: "kpi-grid", items: [{ label: "Annual Yield", formula: "annualYield", format: "usd" }] }],
    });
    const audit = verifyGenUiSpecMath(buggy, MOCK_SOL_POOL);
    expect(audit.verified).toBe(false);
    expect(audit.issues.some((i) => i.includes("%-scale trap") && i.includes("apy"))).toBe(true);
  });

  it("catches %-scale compounding trap (pow(1 + apy, years) without / 100)", () => {
    const buggy = makeBaseSpec({
      computed: [{ key: "finalVal", formula: "capital * pow(1 + apy, years)" }],
      widgets: [{ type: "kpi-grid", items: [{ label: "Final Value", formula: "finalVal", format: "usd" }] }],
    });
    const audit = verifyGenUiSpecMath(buggy, MOCK_SOL_POOL);
    expect(audit.verified).toBe(false);
    expect(audit.issues.some((i) => i.includes("%-scale trap") && i.includes("apy"))).toBe(true);
  });

  it("catches divide-by-zero risk when a denominator input reaches min=0", () => {
    const buggy = makeBaseSpec({
      inputs: [
        { key: "capital", label: "Capital", kind: "slider", min: 500, max: 10_000, step: 100, defaultValue: 5_000, unit: "$" },
        { key: "months", label: "Months", kind: "slider", min: 0, max: 24, step: 1, defaultValue: 12 },
      ],
      computed: [{ key: "perMonth", formula: "capital / months" }],
      widgets: [{ type: "kpi-grid", items: [{ label: "Monthly", formula: "perMonth", format: "usd" }] }],
    });
    const audit = verifyGenUiSpecMath(buggy, MOCK_SOL_POOL);
    expect(audit.verified).toBe(false);
    expect(audit.issues.some((i) => i.includes("Division-by-zero"))).toBe(true);
  });

  it("catches NaN/Infinity domain overflows, dead constant KPIs, and undefined identifiers", () => {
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
    expect(overflowAudit.issues.some((i) => i.includes("overflows") || i.includes("negative"))).toBe(true);

    const deadSpec = makeBaseSpec({
      computed: [{ key: "fixed", formula: "420" }],
      widgets: [{ type: "kpi-grid", items: [{ label: "Hardcoded", formula: "fixed", format: "usd" }] }],
    });
    const deadAudit = verifyGenUiSpecMath(deadSpec, MOCK_SOL_POOL);
    expect(deadAudit.verified).toBe(false);
    expect(deadAudit.issues.some((i) => i.includes("Sensitivity"))).toBe(true);

    const undefSpec = makeBaseSpec({
      computed: [{ key: "broken", formula: "missingVar * 2" }],
      widgets: [{ type: "kpi-grid", items: [{ label: "Broken", formula: "broken", format: "usd" }] }],
    });
    const undefAudit = verifyGenUiSpecMath(undefSpec, MOCK_SOL_POOL);
    expect(undefAudit.verified).toBe(false);
    expect(undefAudit.issues.some((i) => i.includes("Unknown identifier"))).toBe(true);
  });

  it("catches mixed USD + VND breakdown bars and auto-sanitizes to primary currency in verifyAndAttachMathAudit", () => {
    const mixedCurrencySpec = makeBaseSpec({
      computed: [
        { key: "spotUsd", formula: "capital * 0.6" },
        { key: "lpUsd", formula: "capital * 0.4" },
        { key: "totalVnd", formula: "capital * usdToVnd" },
        { key: "annualYield", formula: "capital * (apy / 100)" },
      ],
      widgets: [
        { type: "kpi-grid", items: [{ label: "Annual Yield", formula: "annualYield", format: "usd" }] },
        {
          type: "breakdown",
          title: "Phân bổ vốn",
          items: [
            { label: "Spot SOL", formula: "spotUsd", format: "usd", color: "sky" },
            { label: "CLMM LP", formula: "lpUsd", format: "usd", color: "emerald" },
            { label: "Tổng VND", formula: "totalVnd", format: "vnd", color: "amber" },
          ],
        },
      ],
    });

    const rawAudit = verifyGenUiSpecMath(mixedCurrencySpec, MOCK_SOL_POOL);
    expect(rawAudit.verified).toBe(false);
    expect(rawAudit.issues.some((i) => i.includes("Mixed-unit breakdown"))).toBe(true);

    // verifyAndAttachMathAudit auto-sanitizes the mixed breakdown to primary USD items
    const sanitized = verifyAndAttachMathAudit(mixedCurrencySpec, MOCK_SOL_POOL);
    expect(sanitized.mathAudit?.verified).toBe(true);
    expect(sanitized.mathAudit?.repaired).toBe(true);
    const breakdownWidget = sanitized.widgets.find((w) => w.type === "breakdown");
    expect(breakdownWidget?.type).toBe("breakdown");
    if (breakdownWidget?.type === "breakdown") {
      expect(breakdownWidget.items).toHaveLength(2);
      expect(breakdownWidget.items.every((it) => it.format === "usd")).toBe(true);
    }

    // Also catch extreme >1000x mixed-scale collapse even when formats appear identical
    const extremeScaleSpec = makeBaseSpec({
      computed: [
        { key: "tinyUsd", formula: "capital * 0.0001" },
        { key: "hugeUsd", formula: "capital * 100" },
        { key: "annualYield", formula: "capital * (apy / 100)" },
      ],
      widgets: [
        { type: "kpi-grid", items: [{ label: "Annual Yield", formula: "annualYield", format: "usd" }] },
        {
          type: "breakdown",
          title: "Scale Clash",
          items: [
            { label: "Small", formula: "tinyUsd", format: "usd" },
            { label: "Huge", formula: "hugeUsd", format: "usd" },
          ],
        },
      ],
    });
    const scaleAudit = verifyGenUiSpecMath(extremeScaleSpec, MOCK_SOL_POOL);
    expect(scaleAudit.verified).toBe(false);
    expect(scaleAudit.issues.some((i) => i.includes("Mixed-scale breakdown"))).toBe(true);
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

    // Already-aligned slider preserves its original step
    const capInput = normalized!.inputs.find((i) => i.key === "capital")!;
    expect(capInput.step).toBe(250);
    expect(capInput.defaultValue).toBe(3_000);
  });

  it("catches mathematically impossible positive IL / 0% crash IL (Jensen's Inequality) and verifies buildClmmLpVsHodlSpec 5/5", () => {
    // Exact live LLM bug: 100% SOL HODL + wrong below-range lpPosUsd yields +4.5% positive IL at -15% and 0% IL at -30% crash!
    const brokenPositiveIlSpec: GenUiAppSpec = {
      version: "1.0",
      badge: "Broken LP Model",
      subtitle: "Buggy 100% SOL HODL producing positive IL",
      inputs: [
        { key: "capitalUsd", label: "Vốn LP", kind: "slider", min: 500, max: 50_000, step: 500, defaultValue: 5_000, unit: "$" },
        { key: "rangePct", label: "Biên độ", kind: "slider", min: 5, max: 50, step: 5, defaultValue: 15, unit: "%" },
      ],
      computed: [
        { key: "simPrice", formula: "spotPrice" },
        { key: "pa", formula: "spotPrice * max(1 - rangePct / 100, 0.05)" },
        { key: "pb", formula: "spotPrice * (1 + rangePct / 100)" },
        { key: "hodlValueUsd", formula: "capitalUsd * safeDiv(simPrice, spotPrice)" },
        {
          key: "lpPosUsd",
          formula:
            "if(simPrice <= pa, capitalUsd * safeDiv(simPrice, spotPrice), if(simPrice >= pb, capitalUsd * (1 + rangePct / 200), capitalUsd * sqrt(safeDiv(simPrice, spotPrice))))",
        },
        { key: "ilUsd", formula: "lpPosUsd - hodlValueUsd" },
        { key: "ilPct", formula: "pct(ilUsd, max(hodlValueUsd, 1))" },
      ],
      widgets: [
        {
          type: "kpi-grid",
          items: [
            { label: "LP Value", formula: "lpPosUsd", format: "usd" },
            { label: "Impermanent Loss", formula: "ilPct", format: "pct_signed" },
          ],
        },
        {
          type: "scenario-table",
          title: "Shock Matrix",
          rowVar: "simPrice",
          rowValues: [105, 127.5, 142.5, 150, 172.5, 195],
          rowLabel: "Price",
          rowLabelFormat: "price",
          columns: [
            { label: "LP", formula: "lpPosUsd", format: "usd" },
            { label: "Impermanent Loss", formula: "ilPct", format: "pct_signed" },
          ],
        },
      ],
    };

    const brokenAudit = verifyGenUiSpecMath(brokenPositiveIlSpec, MOCK_SOL_POOL);
    expect(brokenAudit.verified).toBe(false);
    expect(brokenAudit.issues.some((i) => i.includes("Impermanent Loss invariant violated"))).toBe(true);

    // Exact closed-form Uniswap V3 spec passes 5/5 with IL === 0 at 0% and IL < 0 at ±15% & ±30%
    const cleanClmmSpec = buildClmmLpVsHodlSpec({
      pool: MOCK_SOL_POOL,
      capitalUsd: 5_000,
      rangePct: 15,
      horizonDays: 30,
      isVi: true,
    });
    const cleanAudit = verifyGenUiSpecMath(cleanClmmSpec, MOCK_SOL_POOL);
    expect(cleanAudit.verified, `CLMM issues: ${cleanAudit.issues.join("; ")}`).toBe(true);
    expect(cleanAudit.checksPassed).toBe(5);
    expect(cleanAudit.checksTotal).toBe(5);

    const ctx = buildGenUiMarketContext(MOCK_SOL_POOL);
    expect(evaluateGenUiApp(cleanClmmSpec, { shockPct: 0 }, ctx).computed.ilPct).toBe(0);
    for (const shock of [-30, -15, 15, 30]) {
      const ev = evaluateGenUiApp(cleanClmmSpec, { shockPct: shock }, ctx);
      expect(ev.computed.ilUsd).toBeLessThan(0);
      expect(ev.computed.ilPct).toBeLessThan(0);
    }
  });

  it("enforces CLMM range monotonicity (10% -> 15% -> 30% -> 50% strictly decreases effAprPct & fees), asymmetric bounds, and slider headroom", () => {
    const highAprSolPool: SolanaPool = {
      ...MOCK_SOL_POOL,
      priceUsd: 54.76,
      estimatedBaseApr: 450,
    };
    const highCtx = buildGenUiMarketContext(highAprSolPool);

    // 1. Symmetric CLMM spec on 450% live pool: APR & fees strictly decrease across 10% -> 15% -> 30% -> 50% -> 80%
    const symSpec = buildClmmLpVsHodlSpec({
      pool: highAprSolPool,
      capitalUsd: 5_000,
      rangePct: 15,
      horizonDays: 30,
      isVi: true,
    });
    expect(symSpec.mathAudit?.verified, `sym CLMM issues: ${symSpec.mathAudit?.issues.join("; ")}`).toBe(true);
    expect(symSpec.mathAudit?.checksPassed).toBe(5);

    // Base APR slider calibrates raw 450% pool turnover to a realistic ±20% benchmark (<= 120%) with >= 1.5x headroom
    const aprSlider = symSpec.inputs.find((i) => i.key === "baseAprPct")!;
    expect(aprSlider.defaultValue).toBe(120);
    expect(aprSlider.max).toBeGreaterThanOrEqual(aprSlider.defaultValue * 1.5);

    const sweepRanges = [5, 10, 15, 30, 50, 80];
    const sweepResults = sweepRanges.map((r) =>
      evaluateGenUiApp(symSpec, { rangePct: r, shockPct: 0 }, highCtx),
    );
    // At the ±20% benchmark, effAprPct strictly equals baseAprPct (zero counterintuitive shrinkage)
    const benchRes = evaluateGenUiApp(symSpec, { rangePct: 20, shockPct: 0 }, highCtx);
    expect(benchRes.computed.effAprPct).toBeCloseTo(aprSlider.defaultValue, 1);
    for (let i = 0; i < sweepResults.length - 1; i += 1) {
      expect(sweepResults[i].computed.effAprPct).toBeGreaterThan(
        sweepResults[i + 1].computed.effAprPct,
      );
      expect(sweepResults[i].computed.lpFeesUsd).toBeGreaterThan(
        sweepResults[i + 1].computed.lpFeesUsd,
      );
      expect(sweepResults[i].computed.effAprPct).toBeLessThan(265);
    }

    // 2. Asymmetric prompt (-12% đến +18%) spawns TWO separate range sliders (lowerRangePct=12, upperRangePct=18)
    const asymPrompt =
      "Tôi muốn bỏ $5,000 vào LP SOL/USDC trong 30 ngày, đặt khung giá từ -12% đến +18%. Tính tiền phí kiếm được trừ Impermanent Loss khi SOL biến động từ -30% đến +40%, so sánh với mua Spot SOL thường";
    const asymMatch = detectBespokeGenUiFallback(asymPrompt, highAprSolPool)!;
    expect(asymMatch).not.toBeNull();
    expect(asymMatch.spec.mathAudit?.verified, `asym issues: ${asymMatch.spec.mathAudit?.issues.join("; ")}`).toBe(true);
    const lowerInp = asymMatch.spec.inputs.find((i) => i.key === "lowerRangePct");
    const upperInp = asymMatch.spec.inputs.find((i) => i.key === "upperRangePct");
    expect(lowerInp?.defaultValue).toBe(12);
    expect(upperInp?.defaultValue).toBe(18);

    // Widening EITHER lowerRangePct (12 -> 25 -> 45) OR upperRangePct (18 -> 35 -> 60) strictly reduces effAprPct
    const lowerSweep = [12, 25, 45].map((l) =>
      evaluateGenUiApp(asymMatch.spec, { lowerRangePct: l, shockPct: 0 }, highCtx).computed.effAprPct,
    );
    expect(lowerSweep[0]).toBeGreaterThan(lowerSweep[1]);
    expect(lowerSweep[1]).toBeGreaterThan(lowerSweep[2]);

    const upperSweep = [18, 35, 60].map((u) =>
      evaluateGenUiApp(asymMatch.spec, { upperRangePct: u, shockPct: 0 }, highCtx).computed.effAprPct,
    );
    expect(upperSweep[0]).toBeGreaterThan(upperSweep[1]);
    expect(upperSweep[1]).toBeGreaterThan(upperSweep[2]);

    // 3. Old flat-clamped spec (capEfficiency clamp(..., 1, 5) + min(..., 180)) MUST FAIL verifier!
    const stuckAprSpec: GenUiAppSpec = {
      ...symSpec,
      computed: (symSpec.computed ?? []).map((c) => {
        if (c.key === "rawConc") {
          return { key: "rawConc", formula: "clamp(safeDiv(1, max(1 - sqrt(safeDiv(pa, max(spotPrice, 0.000001))), 0.08)), 1, 5)" };
        }
        if (c.key === "effAprPct") {
          return { key: "effAprPct", formula: "min(clamp(safeDiv(baseAprPct, 4), 10, 55) * rawConc, 180)" };
        }
        return c;
      }),
    };
    const stuckAudit = verifyGenUiSpecMath(stuckAprSpec, highAprSolPool);
    expect(stuckAudit.verified).toBe(false);
    expect(stuckAudit.issues.some((i) => i.includes("Monotonicity check failed"))).toBe(true);

    // 4. Pinned baseAprPct slider (default 450, max 450) fails headroom check and is auto-expanded by normalizer
    const pinnedSpec: GenUiAppSpec = {
      ...symSpec,
      inputs: symSpec.inputs.map((i) =>
        i.key === "baseAprPct" ? { ...i, max: 450, defaultValue: 450 } : i,
      ),
    };
    const pinnedAudit = verifyGenUiSpecMath(pinnedSpec, highAprSolPool);
    expect(pinnedAudit.verified).toBe(false);
    expect(pinnedAudit.issues.some((i) => i.includes("Slider headroom check failed"))).toBe(true);

    const normalizedPinned = parseAndNormalizeGenUiAppSpec(pinnedSpec)!;
    const expandedApr = normalizedPinned.inputs.find((i) => i.key === "baseAprPct")!;
    expect(expandedApr.max).toBeGreaterThanOrEqual(450 * 1.5);
  });

  it("blocks 50/50 breakdown double-counting (Phí LP + LP ròng), auto-sanitizes it, and allows clean 50/50 capital splits", () => {
    // Buggy breakdown combining child 'Phí LP kiếm được' with aggregate 'LP ròng'
    const doubleCountSpec = makeBaseSpec({
      computed: [
        { key: "lpFeesUsd", formula: "capital * (apy / 100)" },
        { key: "lpNetPnlUsd", formula: "lpFeesUsd" },
      ],
      widgets: [
        { type: "kpi-grid", items: [{ label: "Phí LP", formula: "lpFeesUsd", format: "usd" }] },
        {
          type: "breakdown",
          title: "Phân rã PnL của LP tại giá hiện tại",
          items: [
            { label: "Phí LP kiếm được", formula: "lpFeesUsd", format: "usd", color: "emerald" },
            { label: "LP ròng", formula: "lpNetPnlUsd", format: "usd_signed", color: "sky" },
          ],
        },
      ],
    });
    const badAudit = verifyGenUiSpecMath(doubleCountSpec, MOCK_SOL_POOL);
    expect(badAudit.verified).toBe(false);
    expect(badAudit.issues.some((i) => i.includes("Double-counting breakdown"))).toBe(true);

    // Auto-sanitization removes the broken double-counted breakdown so clean widgets still pass 5/5
    const sanitized = verifyAndAttachMathAudit(doubleCountSpec, MOCK_SOL_POOL);
    expect(sanitized.mathAudit?.verified).toBe(true);
    expect(sanitized.mathAudit?.repaired).toBe(true);
    expect(sanitized.widgets.some((w) => w.type === "breakdown")).toBe(false);

    // Legitimate independent 50/50 Spot vs LP capital allocation passes 5/5 with ZERO false positives
    const legit5050Spec = makeBaseSpec({
      inputs: [
        { key: "capital", label: "Vốn", kind: "slider", min: 1000, max: 50_000, step: 500, defaultValue: 10_000, unit: "$" },
        { key: "spotWeightPct", label: "Tỷ trọng Spot", kind: "slider", min: 0, max: 100, step: 5, defaultValue: 50, unit: "%" },
      ],
      computed: [
        { key: "spotCapitalUsd", formula: "capital * (spotWeightPct / 100)" },
        { key: "lpCapitalUsd", formula: "capital * ((100 - spotWeightPct) / 100)" },
      ],
      widgets: [
        { type: "kpi-grid", items: [{ label: "Vốn Spot", formula: "spotCapitalUsd", format: "usd" }] },
        {
          type: "breakdown",
          title: "Phân bổ vốn Spot vs LP",
          items: [
            { label: "Vốn Spot SOL", formula: "spotCapitalUsd", format: "usd", color: "sky" },
            { label: "Vốn CLMM LP", formula: "lpCapitalUsd", format: "usd", color: "emerald" },
          ],
        },
      ],
    });
    const legitAudit = verifyGenUiSpecMath(legit5050Spec, MOCK_SOL_POOL);
    expect(legitAudit.verified, `legit 50/50 issues: ${legitAudit.issues.join("; ")}`).toBe(true);
    expect(legitAudit.checksPassed).toBe(5);
  });

  it("verifies live Jupiter slippage consistency when expectedSlippagePct is provided", () => {
    const slipSpec = makeBaseSpec({
      inputs: [
        { key: "entryUsd", label: "Position Size", kind: "slider", min: 100, max: 25_000, step: 100, defaultValue: 2_000, unit: "$" },
      ],
      computed: [
        { key: "slippageCostUsd", formula: "min(entryUsd, entryUsd * (0.25 / 100))" },
      ],
      widgets: [
        { type: "kpi-grid", items: [{ label: "Slippage Cost", formula: "slippageCostUsd", format: "usd" }] },
      ],
    });

    // Matches live 0.25% slippage -> PASS
    expect(
      verifyGenUiSpecMath(slipSpec, MOCK_SOL_POOL, false, { expectedSlippagePct: 0.25 }).verified,
    ).toBe(true);

    // Ignores live 18.5% rug slippage -> FAIL
    const mismatched = verifyGenUiSpecMath(slipSpec, MOCK_SOL_POOL, false, {
      expectedSlippagePct: 18.5,
    });
    expect(mismatched.verified).toBe(false);
    expect(mismatched.issues.some((i) => i.includes("Slippage consistency check failed"))).toBe(true);
  });
});

describe("harness session-store & strict LLM call budget guard", () => {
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

    // Expired session resets cleanly past SESSION_TTL_MS
    const renewed = getOrCreateHarnessSession("ses_demo_1", t0 + SESSION_TTL_MS + 10_000);
    expect(renewed.turnCount).toBe(0);
    expect(renewed.cumulativeLlmCalls).toBe(0);

    // Bounded LRU map never exceeds MAX_SESSIONS
    clearHarnessSessionsForTest();
    for (let i = 0; i < MAX_SESSIONS + 25; i += 1) {
      getOrCreateHarnessSession(`ses_lru_${i}`, t0 + i * 10);
    }
    expect(getHarnessSessionCount()).toBe(MAX_SESSIONS);
  });

  it("enforces MAX_LLM_CALLS_PER_TURN = 4 with mocked fetch (zero live network calls)", async () => {
    expect(MAX_LLM_CALLS_PER_TURN).toBe(4);
    const makeToolCallResponse = () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: "",
                tool_calls: [
                  {
                    id: "tc_1",
                    type: "function",
                    function: {
                      name: "compute_quant_math",
                      arguments: JSON.stringify({ mode: "borrow_liquidation", collateralQty: 80, debtUsd: 3000 }),
                    },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );

    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => makeToolCallResponse());

    const runner = new AgentToolRunner(undefined, "ses_budget_test");
    const res = await runLlmReActPlanner({
      prompt: "Calculate Kamino borrow liquidation",
      currentGraph: { nodes: [], edges: [] },
      effectivePoolAddr: MOCK_SOL_POOL.address,
      activePoolMeta: MOCK_SOL_POOL,
      resolvedBoardPools: [MOCK_SOL_POOL],
      conversationHistory: [],
      runner,
      overrides: {},
      baseUrl: "https://mock.local/v1",
      apiKey: "test-key",
      model: "deepseek-flash",
      isThinkingDisabled: true,
    });

    expect(res.llmCallsUsed).toBe(MAX_LLM_CALLS_PER_TURN);
    expect(fetchMock).toHaveBeenCalledTimes(MAX_LLM_CALLS_PER_TURN);
    expect(runner.trace.some((step) => step.tool === "compute_quant_math")).toBe(true);
  });

  it("auto-repairs a buggy genui-app formula within the 3-call budget using verify_formula_spec", async () => {
    const buggySpec = makeBaseSpec({
      computed: [{ key: "annualYield", formula: "capital * apy" }],
      widgets: [{ type: "kpi-grid", items: [{ label: "Annual Yield", formula: "annualYield", format: "usd" }] }],
    });
    const fixedSpec = makeBaseSpec({});

    let callIdx = 0;
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      callIdx += 1;
      if (callIdx === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: "",
                  tool_calls: [
                    {
                      id: "tc_calc",
                      type: "function",
                      function: {
                        name: "compute_quant_math",
                        arguments: JSON.stringify({ mode: "rwa_yield", capitalUsd: 10000 }),
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      const planPayload = {
        action: "replace",
        reply: "Built custom yield model.",
        newNodes: [
          {
            kind: "genui-app",
            title: "Yield Model",
            summary: "Custom yield calculator",
            genUiApp: callIdx === 2 ? buggySpec : fixedSpec,
          },
        ],
        followUpPrompts: ["Stress test APY"],
      };
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify(planPayload) } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const runner = new AgentToolRunner(undefined, "ses_repair_test");
    const res = await runLlmReActPlanner({
      prompt: "Model my yield in a bespoke micro-app",
      currentGraph: { nodes: [], edges: [] },
      effectivePoolAddr: MOCK_SOL_POOL.address,
      activePoolMeta: MOCK_SOL_POOL,
      resolvedBoardPools: [MOCK_SOL_POOL],
      conversationHistory: [],
      runner,
      overrides: {},
      baseUrl: "https://mock.local/v1",
      apiKey: "test-key",
      model: "deepseek-flash",
      isThinkingDisabled: true,
    });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(res.llmCallsUsed).toBe(3);
    expect(res.repaired).toBe(true);
    expect(res.mathAudit?.verified).toBe(true);
    expect(res.mathAudit?.repaired).toBe(true);
    expect(runner.trace.some((step) => step.tool === "verify_formula_spec")).toBe(true);
  });

  it("rejects domain errors (/0, %0, sqrt(<0), log(<=0)) in strict AST mode, verifies strategy-cards weight sum === 100%, and logs explicit repairs[]", () => {
    // 1. Strict AST evaluation rejects division by zero and invalid domain calls instead of silently returning 0
    expect(evaluateSafeFormula("10 / 0", {}, { strict: true }).ok).toBe(false);
    expect(evaluateSafeFormula("10 % 0", {}, { strict: true }).ok).toBe(false);
    expect(evaluateSafeFormula("sqrt(-4)", {}, { strict: true }).ok).toBe(false);
    expect(evaluateSafeFormula("log(0)", {}, { strict: true }).ok).toBe(false);
    expect(evaluateSafeFormula("sqrt(16) + 10 / 2", {}, { strict: true })).toEqual({
      value: 9,
      ok: true,
    });

    // 2. verifyGenUiSpecMath catches division by zero inside swept scenario-table cells!
    const divZeroSweepSpec = makeBaseSpec({
      widgets: [
        {
          type: "scenario-table",
          title: "Broken Sweep",
          rowVar: "shock",
          rowValues: [-20, 0, 20],
          columns: [
            { label: "Bad Ratio", formula: "capital / shock", format: "usd" },
          ],
        },
      ],
    });
    const divZeroAudit = verifyGenUiSpecMath(divZeroSweepSpec, MOCK_SOL_POOL);
    expect(divZeroAudit.verified).toBe(false);
    expect(
      divZeroAudit.issues.some(
        (i) => i.includes("strict math error in table") && i.includes("shock=0"),
      ),
    ).toBe(true);

    // 3. Strategy-cards weights that sum to 130% (not 100%) fail Check 5!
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

    // 4. Sanitizing a broken double-counted breakdown records explicit audit.repairs[] (never silent!)
    const doubleCountSpec = makeBaseSpec({
      computed: [
        { key: "lpFeesUsd", formula: "capital * (apy / 100)" },
        { key: "lpNetPnlUsd", formula: "lpFeesUsd" },
      ],
      widgets: [
        { type: "kpi-grid", items: [{ label: "Phí LP", formula: "lpFeesUsd", format: "usd" }] },
        {
          type: "breakdown",
          title: "Phân rã PnL",
          items: [
            { label: "Phí LP kiếm được", formula: "lpFeesUsd", format: "usd" },
            { label: "LP ròng", formula: "lpNetPnlUsd", format: "usd_signed" },
          ],
        },
      ],
    });
    const attached = verifyAndAttachMathAudit(doubleCountSpec, MOCK_SOL_POOL);
    expect(attached.mathAudit?.repaired).toBe(true);
    expect(attached.mathAudit?.repairs && attached.mathAudit.repairs.length).toBeGreaterThan(0);

    // 5. Boundary-dependent swept /0 inside scenario-table (safe at default bIdx===0, fails at slider min bIdx>0!)
    const boundarySweepSpec = makeBaseSpec({
      inputs: [
        { key: "capital", label: "Capital", kind: "slider", min: 100, max: 10_000, step: 100, defaultValue: 1_000, unit: "$" },
        { key: "rangePct", label: "Range", kind: "slider", min: 10, max: 50, step: 5, defaultValue: 20, unit: "%" },
      ],
      computed: [{ key: "annualYield", formula: "capital * 0.1" }],
      widgets: [
        { type: "kpi-grid", items: [{ label: "Yield", formula: "annualYield", format: "usd" }] },
        {
          type: "scenario-table",
          title: "Boundary Sweep Trap",
          rowVar: "shock",
          rowValues: [-10, 0, 10],
          rowLabel: "Shock",
          columns: [
            // At default rangePct=20, (rangePct + shock) is 10/20/30 (no /0); at min rangePct=10, shock=-10 hits /0!
            { label: "Trap", formula: "capital / (rangePct + shock)", format: "usd" },
          ],
        },
      ],
    });
    const boundarySweepAudit = verifyGenUiSpecMath(boundarySweepSpec, MOCK_SOL_POOL);
    expect(boundarySweepAudit.verified).toBe(false);
    expect(boundarySweepAudit.issues.some((i) => i.includes("Division by zero"))).toBe(true);
  });

  it("handles relaxed LlmActionPlanSchema nulls/truncations, verifier false-positive fixes, bucketed conservation & Prompt Semantic Fidelity", () => {
    // 1. Relaxed LlmActionPlanSchema accepts null optionals, numeric strings, and truncates long labels cleanly
    const relaxedParsed = LlmActionPlanSchema.safeParse({
      action: "replace",
      targetNodeId: null,
      reply: "Built 4-step Jito → Kamino → Jupiter → Orca chain.",
      suggestedPreset: null,
      filterQuery: null,
      followUpPrompts: [
        "Stress test LTV 50%",
        null,
        "A".repeat(240),
        "Compare vs Hold 100 SOL",
        "Check Kamino Liq Price",
        "Extra 6th item sliced cleanly",
        "Extra 7th item sliced cleanly",
      ],
      paramUpdates: null,
      newNodes: [
        {
          kind: "genui-app",
          title: "B".repeat(120),
          branchLabel: null,
          edgeLabel: "Very long edge label that exceeds forty characters cleanly",
          agentReasoning: null,
          poolAddress: null,
          params: { capitalUsd: "15000", shockPct: null, horizonDays: "30" },
          customCalc: null,
          compareConfig: null,
          whaleConfig: null,
          genUiValues: { solQty: "100", ignored: null },
        },
      ],
    });
    expect(relaxedParsed.success).toBe(true);
    if (relaxedParsed.success) {
      expect(relaxedParsed.data.targetNodeId).toBeUndefined();
      expect(relaxedParsed.data.suggestedPreset).toBeUndefined();
      expect(relaxedParsed.data.followUpPrompts?.length).toBeLessThanOrEqual(5);
      expect(relaxedParsed.data.newNodes[0].title.length).toBe(100);
      expect(relaxedParsed.data.newNodes[0].edgeLabel?.length).toBe(40);
      expect(relaxedParsed.data.newNodes[0].params?.capitalUsd).toBe(15_000);
      expect(relaxedParsed.data.newNodes[0].genUiValues?.solQty).toBe(100);
    }

    // 2. Guard-aware Check 2 + %-scale fixes + Collateral/Debt breakdown exemption pass 5/5
    const guardedLeverageSpec: GenUiAppSpec = {
      version: "1.0",
      badge: "Guarded Kamino Chain",
      subtitle: "Verifies guarded division, safeDiv %-scaling, and collateral vs debt breakdown",
      inputs: [
        { key: "solQty", label: "SOL Collateral", kind: "slider", min: 10, max: 500, step: 10, defaultValue: 100, unit: "SOL" },
        { key: "stakeApyPct", label: "Jito APY", kind: "slider", min: 0, max: 20, step: 0.5, defaultValue: 7, unit: "%" },
        { key: "ltvPct", label: "Kamino LTV", kind: "slider", min: 0, max: 75, step: 5, defaultValue: 40, unit: "%" },
        { key: "liqThresholdPct", label: "Liq Threshold", kind: "slider", min: 65, max: 88, step: 1, defaultValue: 80, unit: "%" },
        { key: "holdDays", label: "Horizon", kind: "slider", min: 7, max: 180, step: 1, defaultValue: 30, unit: "d" },
        { key: "shockPct", label: "Price Shock", kind: "slider", min: -50, max: 60, step: 5, defaultValue: 0, unit: "%" },
      ],
      computed: [
        { key: "initialCollateralUsd", formula: "solQty * spotPrice" },
        { key: "borrowUsd", formula: "safeDiv(initialCollateralUsd * ltvPct, 100)" },
        { key: "stakingYieldUsd", formula: "initialCollateralUsd * stakeApyPct * holdDays / (365 * 100)" },
        { key: "simPrice", formula: "spotPrice * max(1 + shockPct * 0.01, 0.05)" },
        { key: "collateralValUsd", formula: "solQty * simPrice + stakingYieldUsd" },
        // Guarded division inside if() must NOT false-fail at ltvPct = min(0)
        { key: "healthFactor", formula: "if(borrowUsd > 0, (collateralValUsd * (liqThresholdPct / 100)) / borrowUsd, 99)" },
        // Numerator * 100 cancellation inside safeDiv must NOT false-fail %-scale trap
        { key: "liquidationPrice", formula: "if(borrowUsd > 0, safeDiv(borrowUsd * 100, solQty * liqThresholdPct), 0)" },
      ],
      widgets: [
        {
          type: "kpi-grid",
          items: [
            { label: "Health Factor", formula: "healthFactor", format: "number", positiveWhen: "gt0" },
            { label: "Liq. Price", formula: "liquidationPrice", format: "price" },
          ],
        },
        {
          type: "breakdown",
          title: "Collateral vs Borrowed Debt",
          items: [
            { label: "jitoSOL Collateral", formula: "initialCollateralUsd", format: "usd", color: "sky" },
            { label: "Kamino Borrowed Debt", formula: "borrowUsd", format: "usd", color: "amber" },
          ],
        },
      ],
      executionSteps: [
        {
          id: "step_stake",
          protocol: "jito",
          action: "stake",
          title: "Stake SOL on Jito",
          inputSymbol: "SOL",
          outputSymbol: "jitoSOL",
          amountFormula: "initialCollateralUsd",
          fundingSource: "wallet",
          conditionFormula: "initialCollateralUsd >= 1",
        },
        {
          id: "step_borrow",
          protocol: "kamino",
          action: "borrow",
          title: "Borrow USDC on Kamino",
          inputSymbol: "jitoSOL",
          outputSymbol: "USDC",
          amountFormula: "borrowUsd",
          fundingSource: "prior-step",
          dependsOnStepId: "step_stake",
          conditionFormula: "borrowUsd >= 1",
        },
      ],
    };
    const guardedAudit = verifyGenUiSpecMath(guardedLeverageSpec, MOCK_SOL_POOL);
    expect(guardedAudit.verified, `guarded issues: ${guardedAudit.issues.join("; ")}`).toBe(true);
    expect(guardedAudit.checksPassed).toBe(5);

    // 3. Degenerate self-transfer on borrow (SOL -> SOL) & borrow-bucket over-allocation are caught
    const badExecSpec: GenUiAppSpec = {
      ...guardedLeverageSpec,
      executionSteps: [
        ...guardedLeverageSpec.executionSteps!.slice(0, 1),
        {
          id: "step_bad_borrow",
          protocol: "kamino",
          action: "borrow",
          title: "Broken Self-Borrow",
          inputSymbol: "SOL",
          outputSymbol: "SOL",
          amountFormula: "borrowUsd",
          fundingSource: "prior-step",
          dependsOnStepId: "step_stake",
        },
        {
          id: "step_over_lp",
          protocol: "orca",
          action: "lp",
          title: "Over-Allocated Borrowed LP",
          inputSymbol: "SOL",
          outputSymbol: "SOL/USDC",
          amountFormula: "initialCollateralUsd",
          fundingSource: "borrowed",
          dependsOnStepId: "step_bad_borrow",
        },
      ],
    };
    const badExecAudit = verifyGenUiSpecMath(badExecSpec, MOCK_SOL_POOL);
    expect(badExecAudit.verified).toBe(false);
    expect(badExecAudit.issues.some((i) => i.includes("identical token"))).toBe(true);
    expect(badExecAudit.issues.some((i) => i.includes("borrowed-capital conservation"))).toBe(true);

    // 4. Semantic Fidelity catches mismatched generic $500 fallback vs passes exact 4-step composable chain
    const fourStepPrompt =
      "Tôi có 100 SOL muốn chạy chuỗi 4 bước liên kết: Bước 1 stake 100 SOL qua Jito nhận jitoSOL (lãi 7%/năm), Bước 2 thế chấp toàn bộ jitoSOL trên Kamino vay USDC ở LTV 40% (lãi vay 8%/năm), Bước 3 dùng 50% số USDC vay được đổi sang SOL qua Jupiter, Bước 4 ghép cặp SOL và phần USDC còn lại nạp LP trên Orca khung ±15% trong 30 ngày. Tính giá thanh lý Kamino, lợi nhuận ròng 30 ngày, bảng sốc giá SOL -30% đến +40% và dựng chuỗi quy trình thực thi 4 bước nối tiếp.";
    const intentCtx = resolveIntentWithMarketPrices(
      classifyPromptIntent(fourStepPrompt, { nodes: [], edges: [] }, { locale: "vi" }),
      { SOL: MOCK_SOL_POOL.priceUsd },
    );

    const mismatchedGenericSpec: GenUiAppSpec = {
      ...buildLeverageLpCashflowFallbackSpec(MOCK_SOL_POOL, false),
      inputs: buildLeverageLpCashflowFallbackSpec(MOCK_SOL_POOL, false).inputs.map((inp) =>
        inp.key === "equityUsd" ? { ...inp, defaultValue: 500 } : inp,
      ),
    };
    const mismatchFidelity = verifySpecSemanticFidelity(intentCtx, mismatchedGenericSpec, MOCK_SOL_POOL);
    expect(mismatchFidelity.status).toBe("mismatch");
    expect(mismatchFidelity.missingProtocols).toEqual(expect.arrayContaining(["jito", "orca"]));
    expect(mismatchFidelity.missingParams.some((p) => p.includes("capital"))).toBe(true);

    // Exact composable chain builder + detectBespokeGenUiFallback Tier 1 pass 5/5 AST + "exact" semantic fidelity
    const composableBuilt = buildComposableDeFiChainSpec({
      intentCtx,
      pool: MOCK_SOL_POOL,
      isVi: true,
    });
    const exactFidelity = verifySpecSemanticFidelity(intentCtx, composableBuilt.spec, MOCK_SOL_POOL);
    expect(exactFidelity.status, `issues: ${exactFidelity.issues.join("; ")}`).toBe("exact");
    expect(exactFidelity.checksPassed).toBe(5);

    const tier1Dispatch = detectBespokeGenUiFallback(fourStepPrompt, MOCK_SOL_POOL, undefined, intentCtx);
    expect(tier1Dispatch).not.toBeNull();
    expect(tier1Dispatch!.spec.mathAudit?.verified).toBe(true);
    expect(tier1Dispatch!.spec.mathAudit?.semanticFidelity?.status).toBe("exact");
    expect(tier1Dispatch!.spec.executionSteps?.length).toBe(4);

    // 5. Wave 2D regressions:
    // (a) Missing Jito stake step (3 steps starting at Kamino with inputSymbol="jitoSOL") MUST classify as "mismatch" (NOT "partial"!)
    const missingJitoStepSpec: GenUiAppSpec = {
      ...composableBuilt.spec,
      executionSteps: (composableBuilt.spec.executionSteps ?? []).filter(
        (s) => s.protocol !== "jito",
      ),
    };
    const missingJitoFidelity = verifySpecSemanticFidelity(
      intentCtx,
      missingJitoStepSpec,
      MOCK_SOL_POOL,
    );
    expect(missingJitoFidelity.status).toBe("mismatch");
    expect(missingJitoFidelity.missingProtocols).toContain("jito");

    // (b) Borrowed-equity double-count at 0% shock (e.g. adding borrowUsd as free profit -> +$1,614 on $6,147 in 30d) MUST fail Check 3!
    const lowSpotPool: SolanaPool = { ...MOCK_SOL_POOL, priceUsd: 61.47 };
    const doubleCountBorrowSpec: GenUiAppSpec = {
      ...composableBuilt.spec,
      computed: (composableBuilt.spec.computed ?? []).map((c) =>
        c.key === "netPnlUsd"
          ? { key: "netPnlUsd", formula: "stakingYieldUsd + lpFeesUsd - borrowCostUsd + borrowUsd * 0.65" }
          : c,
      ),
    };
    const doubleCountAudit = verifyGenUiSpecMath(doubleCountBorrowSpec, lowSpotPool);
    expect(doubleCountAudit.verified).toBe(false);
    expect(
      doubleCountAudit.issues.some((i) => i.includes("Borrowed-equity double-count")),
    ).toBe(true);
  });

  it("compresses PLANNER_SYSTEM_PROMPT <= 9,500 chars, trims board summaries on new prompts, preserves KV-cache tools & parses usage telemetry", async () => {
    // (a) Compressed system prompt <= 9,500 chars (< 10,000 test guard) while retaining critical rules
    expect(PLANNER_SYSTEM_PROMPT.length).toBeLessThanOrEqual(9_500);
    expect(PLANNER_SYSTEM_PROMPT).toContain("update_genui");
    expect(PLANNER_SYSTEM_PROMPT).toContain("executionSteps");
    expect(PLANNER_SYSTEM_PROMPT).toContain("step:1");

    // (b) buildBoardSummary omits full activeGenUiApps spec by default, and includes ONLY the last 1 stripped spec when includeFullActiveGenUiSpec=true
    const specA = verifyAndAttachMathAudit(
      makeBaseSpec({
        badge: "App A",
        widgets: [
          { type: "kpi-grid", items: [{ label: "Yield", formula: "annualYield", format: "usd" }] },
          {
            type: "historical-backtest",
            title: "90d Backtest",
            symbol: "SOL",
            strategy: "clmm-lp",
            candles: [
              { t: 1_704_067_200, d: "2026-01-01", c: 100 },
              { t: 1_704_153_600, d: "2026-01-02", c: 105 },
            ],
            goldCandles: [{ t: 1_704_067_200, c: 2800 }],
          },
        ],
      }),
      MOCK_SOL_POOL,
    );
    const specB = verifyAndAttachMathAudit(
      makeBaseSpec({
        badge: "App B",
        widgets: [
          { type: "kpi-grid", items: [{ label: "Yield", formula: "annualYield", format: "usd" }] },
          {
            type: "historical-backtest",
            title: "90d Backtest B",
            symbol: "SOL",
            strategy: "clmm-lp",
            candles: [{ t: 1_704_067_200, d: "2026-01-01", c: 100 }],
            goldCandles: [{ t: 1_704_067_200, c: 2800 }],
          },
        ],
      }),
      MOCK_SOL_POOL,
    );
    const graphWithTwoApps = {
      nodes: [
        {
          id: "node_genui_1",
          kind: "genui-app" as const,
          title: "First App",
          poolAddress: MOCK_SOL_POOL.address,
          collapsed: false,
          params: {
            capitalUsd: 5000,
            rangeMinPct: -15,
            rangeMaxPct: 15,
            shockPct: 0,
            hedgeShiftPct: 0,
            goldWeightPct: 0,
            usdcWeightPct: 0,
            horizonDays: 30,
          },
          genUiApp: specA,
        },
        {
          id: "node_genui_2",
          kind: "genui-app" as const,
          title: "Second App",
          poolAddress: MOCK_SOL_POOL.address,
          collapsed: false,
          params: {
            capitalUsd: 5000,
            rangeMinPct: -15,
            rangeMaxPct: 15,
            shockPct: 0,
            hedgeShiftPct: 0,
            goldWeightPct: 0,
            usdcWeightPct: 0,
            horizonDays: 30,
          },
          genUiApp: specB,
        },
      ],
      edges: [],
    };

    const compactSummary = buildBoardSummary({
      currentGraph: graphWithTwoApps,
      effectivePoolAddr: MOCK_SOL_POOL.address,
      activePoolMeta: MOCK_SOL_POOL,
      resolvedBoardPools: [MOCK_SOL_POOL],
    });
    expect(compactSummary.activeGenUiApps).toHaveLength(2);
    expect("spec" in compactSummary.activeGenUiApps[0]).toBe(false);
    expect(compactSummary.activeGenUiApps[1]).toMatchObject({
      id: "node_genui_2",
      badge: "App B",
      inputKeys: ["capital", "apy", "years"],
    });

    const editSummary = buildBoardSummary({
      currentGraph: graphWithTwoApps,
      effectivePoolAddr: MOCK_SOL_POOL.address,
      activePoolMeta: MOCK_SOL_POOL,
      resolvedBoardPools: [MOCK_SOL_POOL],
      includeFullActiveGenUiSpec: true,
    });
    expect(editSummary.activeGenUiApps).toHaveLength(1);
    expect(editSummary.activeGenUiApps[0].id).toBe("node_genui_2");
    const includedSpec = (
      editSummary.activeGenUiApps[0] as { spec?: Record<string, unknown> }
    ).spec;
    expect(includedSpec).toBeDefined();
    expect(includedSpec?.mathAudit).toBeUndefined();
    const backtestWidget = (
      includedSpec?.widgets as Array<Record<string, unknown>>
    )?.find((w) => w.type === "historical-backtest");
    expect(backtestWidget?.candles).toBeUndefined();
    expect(backtestWidget?.candleCount).toBe(1);

    // (c) callDeepSeekCompletion parses usage + cacheHitRatePct + estimatedCostUsd (both DeepSeek & OpenAI cached_tokens shapes)
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          choices: [{ finish_reason: "stop", message: { content: "{}" } }],
          usage: {
            prompt_tokens: 4_000,
            completion_tokens: 1_000,
            total_tokens: 5_000,
            prompt_cache_hit_tokens: 3_200,
            prompt_cache_miss_tokens: 800,
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const completion = await callDeepSeekCompletion({
      baseUrl: "https://mock.local/v1",
      apiKey: "test-key",
      model: "deepseek-chat",
      isThinkingDisabled: true,
      messages: [{ role: "user", content: "hi" }],
      includeTools: true,
      toolChoice: "none",
      forceJsonFormat: true,
    });
    expect(completion.usage).not.toBeNull();
    expect(completion.usage?.promptTokens).toBe(4_000);
    expect(completion.usage?.completionTokens).toBe(1_000);
    expect(completion.usage?.totalTokens).toBe(5_000);
    expect(completion.usage?.cacheHitTokens).toBe(3_200);
    expect(completion.usage?.cacheMissTokens).toBe(800);
    expect(completion.usage?.cacheHitRatePct).toBe(80);
    // 3200/1e6 * 0.028 + 800/1e6 * 0.28 + 1000/1e6 * 0.42 = 0.0000896 + 0.000224 + 0.00042 = 0.000734
    expect(completion.usage?.estimatedCostUsd).toBeCloseTo(0.000734, 5);

    // Also verifies KV-cache tools prefix consistency across Turn 1 (auto) -> Turn 2 (none) in runLlmReActPlanner
    const sentPayloads: Array<Record<string, unknown>> = [];
    let turn = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      turn += 1;
      sentPayloads.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
      if (turn === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: "",
                  tool_calls: [
                    {
                      id: "tc_kv",
                      type: "function",
                      function: {
                        name: "compute_quant_math",
                        arguments: JSON.stringify({ mode: "rwa_yield", capitalUsd: 5000 }),
                      },
                    },
                  ],
                },
              },
            ],
            usage: {
              prompt_tokens: 3_000,
              completion_tokens: 150,
              total_tokens: 3_150,
              prompt_cache_hit_tokens: 1_500,
              prompt_cache_miss_tokens: 1_500,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "stop",
              message: {
                content: JSON.stringify({
                  action: "replace",
                  reply: "Yield model ready.",
                  newNodes: [
                    {
                      kind: "genui-app",
                      title: "Yield Model",
                      genUiApp: makeBaseSpec({}),
                    },
                  ],
                  followUpPrompts: ["Stress test APY"],
                }),
              },
            },
          ],
          usage: {
            prompt_tokens: 3_500,
            completion_tokens: 600,
            total_tokens: 4_100,
            prompt_tokens_details: { cached_tokens: 3_000 },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const kvRunner = new AgentToolRunner(undefined, "ses_kv_cache");
    const kvRes = await runLlmReActPlanner({
      prompt: "Model custom yield curve",
      currentGraph: { nodes: [], edges: [] },
      effectivePoolAddr: MOCK_SOL_POOL.address,
      activePoolMeta: MOCK_SOL_POOL,
      resolvedBoardPools: [MOCK_SOL_POOL],
      conversationHistory: [],
      runner: kvRunner,
      overrides: {},
      baseUrl: "https://mock.local/v1",
      apiKey: "test-key",
      model: "deepseek-chat",
      isThinkingDisabled: true,
    });
    expect(sentPayloads).toHaveLength(2);
    expect(Array.isArray(sentPayloads[0].tools)).toBe(true);
    expect(sentPayloads[0].tool_choice).toBe("auto");
    expect(Array.isArray(sentPayloads[1].tools)).toBe(true);
    expect(sentPayloads[1].tool_choice).toBe("none");
    expect(kvRes.usage?.promptTokens).toBe(6_500);
    expect(kvRes.usage?.cacheHitTokens).toBe(4_500);
    expect(kvRes.usage?.completionTokens).toBe(750);
    expect(kvRes.usage?.totalTokens).toBe(7_250);
  });

  it("routes supported multi-protocol chains through the 0-LLM deterministic fast-path unless forceLlmRetry is true", async () => {
    const prevKey = process.env.LLM_API_KEY;
    const prevBase = process.env.LLM_BASE_URL;
    process.env.LLM_API_KEY = "test-deepseek-key";
    process.env.LLM_BASE_URL = "https://mock-deepseek.local/v1";

    const fourStepPrompt =
      "Tôi có 100 SOL muốn chạy chuỗi 4 bước liên kết: Bước 1 stake 100 SOL qua Jito nhận jitoSOL (lãi 7%/năm), Bước 2 thế chấp toàn bộ jitoSOL trên Kamino vay USDC ở LTV 40% (lãi vay 8%/năm), Bước 3 dùng 50% số USDC vay được đổi sang SOL qua Jupiter, Bước 4 ghép cặp SOL và phần USDC còn lại nạp LP trên Orca khung ±15% trong 30 ngày. Tính giá thanh lý Kamino, lợi nhuận ròng 30 ngày, bảng sốc giá SOL -30% đến +40% và dựng chuỗi quy trình thực thi 4 bước nối tiếp.";

    let llmEndpointHits = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("mock-deepseek.local/v1/chat/completions")) {
        llmEndpointHits += 1;
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: "stop",
                message: { content: "{}" },
              },
            ],
            usage: {
              prompt_tokens: 2_000,
              completion_tokens: 100,
              total_tokens: 2_100,
              prompt_cache_hit_tokens: 1_500,
              prompt_cache_miss_tokens: 500,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      // Return empty pool/market JSON for background lookups so fallback uses bundled SOL pool cleanly
      return new Response(JSON.stringify({ data: [], included: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    try {
      // 1. Default run -> deterministic fast-path: 0 LLM calls, non-fallback verified composable engine
      const fastRes = await runAgentGenUi({
        prompt: fourStepPrompt,
        currentGraph: { nodes: [], edges: [] },
        activePoolAddress: "",
        activeSpotPriceUsd: 62,
        locale: "vi",
      });
      expect(llmEndpointHits).toBe(0);
      expect(fastRes.llmCallsUsed).toBe(0);
      expect(fastRes.llmUsage).toBeNull();
      expect(fastRes.fallbackNotice).toEqual({
        isFallback: false,
        tier: "composable-fallback",
        reason: "deterministic-fast-path",
      });
      expect(fastRes.mathAudit?.verified).toBe(true);
      expect(fastRes.mathAudit?.semanticFidelity?.status).toBe("exact");

      // 2. Explicit forceLlmRetry: true -> bypasses fast-path and calls the LLM endpoint
      const retryRes = await runAgentGenUi({
        prompt: fourStepPrompt,
        currentGraph: { nodes: [], edges: [] },
        activePoolAddress: "",
        activeSpotPriceUsd: 62,
        locale: "vi",
        forceLlmRetry: true,
      });
      expect(llmEndpointHits).toBeGreaterThan(0);
      expect(retryRes.llmCallsUsed).toBeGreaterThan(0);
      expect(retryRes.llmUsage?.totalTokens).toBeGreaterThan(0);
    } finally {
      if (prevKey === undefined) delete process.env.LLM_API_KEY;
      else process.env.LLM_API_KEY = prevKey;
      if (prevBase === undefined) delete process.env.LLM_BASE_URL;
      else process.env.LLM_BASE_URL = prevBase;
    }
  });
});
