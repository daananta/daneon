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
  getAuditHardErrorCount,
  runAgentGenUi,
  selectBestGenUiCandidate,
} from "@/lib/agent-genui";
import {
  humanizeChatSemanticItem,
  humanizeFallbackReason,
} from "@/components/workbench/right/RightAiChatPane";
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
      if (url.includes("/pools")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "solana_Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
                type: "pool",
                attributes: {
                  address: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
                  name: "SOL / USDC 0.04%",
                  base_token_price_usd: "80.0",
                  price_change_percentage: { h24: "2.1" },
                  volume_usd: { h24: "89400000" },
                  reserve_in_usd: "42100000",
                  fdv_usd: "45000000000",
                  transactions: { h24: { buys: 18420, sells: 17110 } },
                },
                relationships: {
                  base_token: { data: { id: "solana_So11111111111111111111111111111111111111112" } },
                  quote_token: { data: { id: "solana_EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" } },
                  dex: { data: { id: "orca" } },
                },
              },
            ],
            included: [
              {
                id: "solana_So11111111111111111111111111111111111111112",
                type: "token",
                attributes: {
                  address: "So11111111111111111111111111111111111111112",
                  symbol: "SOL",
                  name: "Wrapped SOL",
                },
              },
              {
                id: "solana_EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
                type: "token",
                attributes: {
                  address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
                  symbol: "USDC",
                  name: "USD Coin",
                },
              },
              {
                id: "orca",
                type: "dex",
                attributes: { name: "Orca" },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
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

describe("hardErrors vs softWarnings separation, Best-Candidate Selection, retry early-stop & clean UI humanizers", () => {
  afterEach(() => {
    clearHarnessSessionsForTest();
    vi.restoreAllMocks();
  });

  it("keeps verified=true when hardErrors=0 even if softWarnings>0, and eliminates multi-branch portfolio false positives", () => {
    // 1. Multi-branch $20,000 LLM-style spec where top-level input is `principalUsd=20000`
    // and Branch-1 collateral is `initialCollateralUsd=10000`, plus PAXG $6000, USDC reserve $4000,
    // conditional Kamino repay at SOL -25%, and a soft advisory warning (non-V3 prep-swap drift).
    const multiBranchLlmSpec: GenUiAppSpec = {
      version: "1.0",
      badge: "3-Branch $20k Strategy",
      subtitle: "50% Jito->Kamino->Orca / 30% PAXG / 20% USDC Reserve",
      inputs: [
        { key: "principalUsd", label: "Principal ($)", kind: "slider", min: 5000, max: 100000, step: 1000, defaultValue: 20000, unit: "$" },
        { key: "leg1Pct", label: "Branch 1 (%)", kind: "slider", min: 0, max: 100, step: 1, defaultValue: 50, unit: "%" },
        { key: "leg2Pct", label: "PAXG (%)", kind: "slider", min: 0, max: 100, step: 1, defaultValue: 30, unit: "%" },
        { key: "ltvPct", label: "Kamino LTV (%)", kind: "slider", min: 0, max: 75, step: 1, defaultValue: 40, unit: "%" },
        { key: "rangePct", label: "Orca Range (%)", kind: "slider", min: 5, max: 50, step: 1, defaultValue: 15, unit: "%" },
        { key: "shockPct", label: "SOL Shock (%)", kind: "slider", min: -50, max: 60, step: 1, defaultValue: 0, unit: "%" },
      ],
      computed: [
        { key: "initialCollateralUsd", formula: "principalUsd * (leg1Pct / 100)" },
        { key: "leg2Usd", formula: "principalUsd * (leg2Pct / 100)" },
        { key: "leg3Usd", formula: "principalUsd * (max(100 - leg1Pct - leg2Pct, 0) / 100)" },
        { key: "simPrice", formula: "spotPrice * max(1 + shockPct / 100, 0.05)" },
        { key: "borrowUsd", formula: "initialCollateralUsd * (ltvPct / 100)" },
        { key: "repayUsd", formula: "if(shockPct <= -25, min(leg3Usd, borrowUsd), 0)" },
        { key: "totalDebtUsd", formula: "max(borrowUsd - repayUsd, 0)" },
        { key: "healthFactor", formula: "if(totalDebtUsd > 0.01, safeDiv(initialCollateralUsd * safeDiv(simPrice, spotPrice) * 0.8, totalDebtUsd), 99)" },
        { key: "liquidationPrice", formula: "if(totalDebtUsd > 0.01, safeDiv(totalDebtUsd, max(safeDiv(initialCollateralUsd, spotPrice) * 0.8, 0.0001)), 0)" },
        { key: "netPnlUsd", formula: "(initialCollateralUsd * safeDiv(simPrice, spotPrice) - totalDebtUsd) + leg2Usd + max(leg3Usd - repayUsd, 0) + borrowUsd - principalUsd" },
      ],
      widgets: [
        {
          type: "kpi-grid",
          items: [
            { label: "Liquidation Price", formula: "liquidationPrice", format: "price" },
            { label: "Health Factor", formula: "healthFactor", format: "number" },
            { label: "Net PnL", formula: "netPnlUsd", format: "usd_signed" },
          ],
        },
        {
          type: "breakdown",
          title: "Portfolio Allocation",
          items: [
            { label: "Branch 1 (Jito→Kamino→Orca)", formula: "initialCollateralUsd", format: "usd" },
            { label: "PAXG Hedge", formula: "leg2Usd", format: "usd" },
            { label: "USDC Reserve", formula: "leg3Usd", format: "usd" },
          ],
        },
        {
          type: "scenario-table",
          title: "SOL Shock Table",
          rowVar: "shockPct",
          rowValues: [-35, -25, -15, 0, 15, 40],
          columns: [
            { label: "Price", formula: "simPrice", format: "price" },
            { label: "Health Factor", formula: "healthFactor", format: "number" },
            { label: "Net PnL", formula: "netPnlUsd", format: "usd_signed" },
          ],
        },
      ],
      executionSteps: [
        {
          id: "s1",
          protocol: "jito",
          action: "stake",
          title: "Stake SOL via Jito",
          inputSymbol: "SOL",
          outputSymbol: "jitoSOL",
          amountFormula: "initialCollateralUsd",
          fundingSource: "wallet",
        },
        {
          id: "s2",
          protocol: "kamino",
          action: "borrow",
          title: "Borrow USDC on Kamino",
          inputSymbol: "jitoSOL",
          outputSymbol: "USDC",
          amountFormula: "borrowUsd",
          fundingSource: "prior-step",
          dependsOnStepId: "s1",
        },
        {
          id: "s3",
          protocol: "jupiter",
          action: "swap",
          title: "Swap 20% Borrowed USDC to SOL (triggers soft V3 drift advisory)",
          inputSymbol: "USDC",
          outputSymbol: "SOL",
          amountFormula: "borrowUsd * 0.2",
          feedsLpStepId: "s4",
          fundingSource: "lp-prep",
          dependsOnStepId: "s2",
        },
        {
          id: "s4",
          protocol: "orca",
          action: "lp",
          title: "Deposit Orca LP",
          inputSymbol: "SOL",
          secondaryInputSymbol: "USDC",
          outputSymbol: "SOL/USDC",
          amountFormula: "borrowUsd",
          rangeLowFormula: "rangePct",
          rangeHighFormula: "rangePct",
          fundingSource: "borrowed",
          dependsOnStepId: "s3",
          dependsOnStepIds: ["s2", "s3"],
        },
        {
          id: "s5",
          protocol: "jupiter",
          action: "swap",
          title: "Buy PAXG via Jupiter",
          inputSymbol: "USDC",
          outputSymbol: "PAXG",
          amountFormula: "leg2Usd",
          fundingSource: "wallet",
        },
        {
          id: "s6",
          protocol: "reserve",
          action: "hold",
          title: "Hold USDC Reserve",
          inputSymbol: "USDC",
          outputSymbol: "USDC",
          amountFormula: "leg3Usd",
          fundingSource: "wallet",
        },
        {
          id: "s7",
          protocol: "kamino",
          action: "repay",
          title: "Conditional Kamino Repay if SOL <= -25%",
          inputSymbol: "USDC",
          outputSymbol: "USDC",
          amountFormula: "repayUsd",
          conditionFormula: "simPrice <= spotPrice * 0.75",
          fundingSource: "prior-step",
          dependsOnStepId: "s2",
          dependsOnStepIds: ["s2", "s6"],
        },
      ],
    };

    const audit = verifyGenUiSpecMath(multiBranchLlmSpec, MOCK_SOL_POOL);
    expect(audit.hardErrors, `Unexpected hard errors: ${audit.hardErrors?.join("; ")}`).toEqual([]);
    expect(audit.verified).toBe(true);
    expect(audit.checksPassed).toBe(5);
    // Soft advisory warning for 20% vs ~48% V3 prep-swap drift is recorded WITHOUT blocking verified=true!
    expect(audit.softWarnings && audit.softWarnings.length).toBeGreaterThan(0);

    // Conditional step s7 (inactive at shockPct=0) still counts toward 7-step Semantic Fidelity S5!
    const threeBranchPrompt = [
      "Tôi có $20,000 muốn chia thành 3 nhánh:",
      "- Nhánh 1 (50% vốn): stake SOL qua Jito (7%/năm), thế chấp jitoSOL trên Kamino vay USDC ở LTV 40% (lãi vay 8%/năm), đổi 50% USDC sang SOL qua Jupiter, rồi ghép nạp LP trên Orca khung ±15%.",
      "- Nhánh 2 (30% vốn): mua PAXG qua Jupiter để phòng thủ.",
      "- Nhánh 3 (20% vốn): giữ USDC dự phòng; nếu giá SOL giảm từ -25% trở lên thì dùng phần USDC này trả bớt nợ Kamino để hạ LTV.",
      "Tính giá thanh lý Kamino, lợi nhuận ròng 30 ngày, bảng sốc giá SOL từ -35% đến +40% và dựng sơ đồ quy trình thực thi đầy đủ các nhánh.",
    ].join("\n");
    const intentCtx = resolveIntentWithMarketPrices(
      classifyPromptIntent(threeBranchPrompt, undefined, { locale: "vi" }),
      { SOL: MOCK_SOL_POOL.priceUsd },
    );
    const semantic = verifySpecSemanticFidelity(intentCtx, multiBranchLlmSpec, MOCK_SOL_POOL);
    expect(semantic.missingProtocols).toEqual([]);
    expect(semantic.missingDeliverables.some((d) => d.includes("executionSteps"))).toBe(false);
    expect(semantic.missingDeliverables.some((d) => d.includes("branchAllocations"))).toBe(false);
  });

  it("stops retry loop early in runLlmReActPlanner when hardErrors=0 or repair fails to reduce hardErrors", async () => {
    // Case A: Repair attempt does NOT reduce hardErrors (stays at 1 hard error) -> stops after 2 calls instead of burning 4!
    const brokenSpec = makeBaseSpec({
      computed: [{ key: "annualYield", formula: "capital * apy" }],
      widgets: [{ type: "kpi-grid", items: [{ label: "Annual Yield", formula: "annualYield", format: "usd" }] }],
    });
    const stuckFetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "stop",
              message: {
                content: JSON.stringify({
                  action: "replace",
                  reply: "Custom yield model.",
                  newNodes: [{ kind: "genui-app", title: "Yield Model", genUiApp: brokenSpec }],
                  followUpPrompts: ["Adjust APY"],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const stuckRes = await runLlmReActPlanner({
      prompt: "Build custom yield calculator",
      currentGraph: { nodes: [], edges: [] },
      effectivePoolAddr: MOCK_SOL_POOL.address,
      activePoolMeta: MOCK_SOL_POOL,
      resolvedBoardPools: [MOCK_SOL_POOL],
      conversationHistory: [],
      runner: new AgentToolRunner(undefined, "ses_early_stop_stuck"),
      overrides: {},
      baseUrl: "https://mock.local/v1",
      apiKey: "test-key",
      model: "deepseek-chat",
      isThinkingDisabled: true,
    });
    expect(stuckFetch).toHaveBeenCalledTimes(2);
    expect(stuckRes.llmCallsUsed).toBe(2);
    expect(stuckRes.llmCallsUsed).toBeLessThan(MAX_LLM_CALLS_PER_TURN);
    vi.restoreAllMocks();

    // Case B: Initial plan has 0 hardErrors (even with softWarnings) -> stops in 1 call!
    const cleanWithSoftWarnSpec = makeBaseSpec({
      executionSteps: [
        {
          id: "step_swap_sol",
          protocol: "jupiter",
          action: "swap",
          title: "Swap SOL",
          inputSymbol: "SOL",
          outputSymbol: "USDC",
          amountFormula: "capital",
          tokenAmountFormula: "capital",
          tokenAmountUnit: "SOL",
        },
      ],
    });
    const cleanFetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "stop",
              message: {
                content: JSON.stringify({
                  action: "replace",
                  reply: "Model ready.",
                  newNodes: [{ kind: "genui-app", title: "Model", genUiApp: cleanWithSoftWarnSpec }],
                  followUpPrompts: ["Stress test"],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const cleanRes = await runLlmReActPlanner({
      prompt: "Build a bespoke yield calculator",
      currentGraph: { nodes: [], edges: [] },
      effectivePoolAddr: MOCK_SOL_POOL.address,
      activePoolMeta: MOCK_SOL_POOL,
      resolvedBoardPools: [MOCK_SOL_POOL],
      conversationHistory: [],
      runner: new AgentToolRunner(undefined, "ses_early_stop_clean"),
      overrides: {},
      baseUrl: "https://mock.local/v1",
      apiKey: "test-key",
      model: "deepseek-chat",
      isThinkingDisabled: true,
    });
    expect(cleanFetch).toHaveBeenCalledTimes(1);
    expect(cleanRes.llmCallsUsed).toBe(1);
    expect(cleanRes.mathAudit?.verified).toBe(true);
    expect(cleanRes.mathAudit?.hardErrors).toEqual([]);
    expect(cleanRes.mathAudit?.softWarnings?.length).toBeGreaterThan(0);
  });

  it("enforces Best-Candidate Selection (never downgrades a better LLM plan to a lower-scoring fallback)", () => {
    const cleanAudit = (checksPassed: number, status: "exact" | "partial" | "mismatch", extra?: {
      missingProtocols?: string[];
      missingDeliverables?: string[];
      missingParams?: string[];
    }) => ({
      mathAudit: {
        verified: true,
        checksPassed: 5,
        checksTotal: 5,
        boundaryPointsTested: 9,
        issues: [],
        hardErrors: [],
        softWarnings: [],
        repaired: false,
        engine: "ast-boundary-verifier-v1" as const,
        verifiedAt: Date.now(),
      },
      semanticFidelity: {
        status,
        checksPassed,
        checksTotal: 5,
        missingProtocols: extra?.missingProtocols ?? [],
        missingParams: extra?.missingParams ?? [],
        missingDeliverables: extra?.missingDeliverables ?? [],
        issues: [],
      },
    });

    // 1. ABSOLUTE PROHIBITION: 0-hard-error LLM (4/5) MUST beat 0-hard-error fallback (2/5)!
    const noDowngrade = selectBestGenUiCandidate(
      cleanAudit(4, "partial"),
      cleanAudit(2, "mismatch", { missingDeliverables: ["reserveBuffer (20% USDC)"] }),
    );
    expect(noDowngrade.winner).toBe("llm");
    expect(noDowngrade.reason).toBe("prevented-semantic-downgrade");

    // 2. Priority 1: 0-hard-error LLM beats fallback with hard errors
    const llmCleanBeatsBrokenFb = selectBestGenUiCandidate(
      cleanAudit(3, "partial"),
      {
        mathAudit: {
          verified: false,
          checksPassed: 3,
          checksTotal: 5,
          boundaryPointsTested: 5,
          issues: ["Division-by-zero"],
          hardErrors: ["Division-by-zero"],
          softWarnings: [],
          repaired: false,
          engine: "ast-boundary-verifier-v1",
          verifiedAt: Date.now(),
        },
        semanticFidelity: cleanAudit(5, "exact").semanticFidelity,
      },
    );
    expect(llmCleanBeatsBrokenFb.winner).toBe("llm");

    // 3. Priority 1: 0-hard-error fallback beats LLM with hard errors
    const cleanFbBeatsBrokenLlm = selectBestGenUiCandidate(
      {
        mathAudit: {
          verified: false,
          checksPassed: 2,
          checksTotal: 5,
          boundaryPointsTested: 5,
          issues: ["Unknown identifier: shockPct"],
          hardErrors: ["Unknown identifier: shockPct"],
          softWarnings: [],
          repaired: false,
          engine: "ast-boundary-verifier-v1",
          verifiedAt: Date.now(),
        },
        semanticFidelity: cleanAudit(5, "exact").semanticFidelity,
      },
      cleanAudit(5, "exact"),
    );
    expect(cleanFbBeatsBrokenLlm.winner).toBe("fallback");

    // 4. Priority 2: Both 0 hard errors -> strictly higher fallback ratio (5/5 vs 3/5) wins
    const higherFbWins = selectBestGenUiCandidate(
      cleanAudit(3, "mismatch", { missingProtocols: ["jito"] }),
      cleanAudit(5, "exact"),
    );
    expect(higherFbWins.winner).toBe("fallback");

    // 5. Priority 3: Equal ratio (3/5) & 0 hard errors -> fallback dropping more core protocols/deliverables loses
    const preserveCore = selectBestGenUiCandidate(
      cleanAudit(3, "partial", { missingProtocols: [], missingDeliverables: [] }),
      cleanAudit(3, "partial", { missingProtocols: ["jito"], missingDeliverables: ["reserveBuffer (20% USDC)"] }),
    );
    expect(preserveCore.winner).toBe("llm");

    // 6. getAuditHardErrorCount respects hardErrors[] over legacy fields
    expect(getAuditHardErrorCount(cleanAudit(5, "exact").mathAudit)).toBe(0);
    expect(getAuditHardErrorCount(null)).toBe(Number.POSITIVE_INFINITY);
  });

  it("keeps a better 0-hard-error LLM plan in runAgentGenUi instead of blindly downgrading to a lower-scoring local fallback", async () => {
    const prevKey = process.env.LLM_API_KEY;
    const prevBase = process.env.LLM_BASE_URL;
    process.env.LLM_API_KEY = "test-deepseek-key";
    process.env.LLM_BASE_URL = "https://mock-deepseek.local/v1";

    // Prompt mixes Jito + Drift + Orca + Spot JUP + PAXG + USDC reserve.
    // The local composable fallback cannot model the extra Spot JUP leg (scores mismatch / missing asset:JUP),
    // while this 0-hard-error LLM plan includes every requested protocol + asset (4/5 partial, missing only APR inputs).
    const bespokeChainPrompt =
      "I have $20,000 USDC: stake 40% SOL via Jito (jitoSOL, 7% APY), collateralize jitoSOL on Drift to borrow USDC at 40% LTV (8% borrow APR), swap 50% borrowed USDC to SOL via Jupiter, LP on Orca ±15%, allocate 20% to Spot JUP, 20% to PAXG, and 20% USDC reserve. Compute Drift liquidation price, 30d net PnL, and shock table -30% to +40%.";

    const llmPartialSpec: GenUiAppSpec = {
      version: "1.0",
      badge: "Jito + Drift + Orca + JUP + PAXG",
      subtitle: "$20,000 4-branch custom Solana chain",
      inputs: [
        { key: "capitalUsd", label: "Capital ($)", kind: "slider", min: 5000, max: 100000, step: 1000, defaultValue: 20000, unit: "$" },
        { key: "stakePct", label: "Jito Stake (%)", kind: "slider", min: 0, max: 100, step: 1, defaultValue: 40, unit: "%" },
        { key: "jupPct", label: "Spot JUP (%)", kind: "slider", min: 0, max: 100, step: 1, defaultValue: 20, unit: "%" },
        { key: "paxgPct", label: "PAXG (%)", kind: "slider", min: 0, max: 100, step: 1, defaultValue: 20, unit: "%" },
        { key: "ltvPct", label: "Drift LTV (%)", kind: "slider", min: 0, max: 75, step: 1, defaultValue: 40, unit: "%" },
        { key: "swapPct", label: "Swap (%)", kind: "slider", min: 0, max: 100, step: 1, defaultValue: 50, unit: "%" },
        { key: "rangePct", label: "Orca Range (%)", kind: "slider", min: 5, max: 50, step: 1, defaultValue: 15, unit: "%" },
        { key: "shockPct", label: "SOL Shock (%)", kind: "slider", min: -50, max: 60, step: 1, defaultValue: 0, unit: "%" },
      ],
      computed: [
        { key: "stakeUsd", formula: "capitalUsd * (stakePct / 100)" },
        { key: "jupUsd", formula: "capitalUsd * (jupPct / 100)" },
        { key: "paxgUsd", formula: "capitalUsd * (paxgPct / 100)" },
        { key: "reserveUsdcUsd", formula: "capitalUsd * (max(100 - stakePct - jupPct - paxgPct, 0) / 100)" },
        { key: "simPrice", formula: "spotPrice * max(1 + shockPct / 100, 0.05)" },
        { key: "borrowUsd", formula: "stakeUsd * (ltvPct / 100)" },
        { key: "liquidationPrice", formula: "if(borrowUsd > 0.01, safeDiv(borrowUsd, max(safeDiv(stakeUsd, spotPrice) * 0.8, 0.0001)), 0)" },
        { key: "healthFactor", formula: "if(borrowUsd > 0.01, safeDiv(stakeUsd * safeDiv(simPrice, spotPrice) * 0.8, borrowUsd), 99)" },
        { key: "netPnlUsd", formula: "(stakeUsd * safeDiv(simPrice, spotPrice) - borrowUsd) + borrowUsd + jupUsd * max(1 + shockPct / 100, 0.05) + paxgUsd + reserveUsdcUsd - capitalUsd" },
      ],
      widgets: [
        {
          type: "kpi-grid",
          items: [
            { label: "Drift Liquidation Price", formula: "liquidationPrice", format: "price" },
            { label: "Health Factor", formula: "healthFactor", format: "number" },
            { label: "Net PnL (30d)", formula: "netPnlUsd", format: "usd_signed" },
          ],
        },
        {
          type: "scenario-table",
          title: "SOL Shock Matrix",
          rowVar: "shockPct",
          rowValues: [-30, -15, 0, 15, 40],
          columns: [
            { label: "SOL Price", formula: "simPrice", format: "price" },
            { label: "Net PnL", formula: "netPnlUsd", format: "usd_signed" },
          ],
        },
      ],
      executionSteps: [
        { id: "s1", protocol: "jito", action: "stake", title: "Stake SOL via Jito for jitoSOL", inputSymbol: "SOL", outputSymbol: "jitoSOL", amountFormula: "stakeUsd", fundingSource: "wallet" },
        { id: "s2", protocol: "reserve", action: "borrow", title: "Borrow USDC on Drift", inputSymbol: "jitoSOL", outputSymbol: "USDC", amountFormula: "borrowUsd", fundingSource: "prior-step", dependsOnStepId: "s1" },
        { id: "s3", protocol: "jupiter", action: "swap", title: "Swap 50% USDC → SOL", inputSymbol: "USDC", outputSymbol: "SOL", amountFormula: "borrowUsd * (swapPct / 100)", feedsLpStepId: "s4", fundingSource: "lp-prep", dependsOnStepId: "s2" },
        { id: "s4", protocol: "orca", action: "lp", title: "Orca LP SOL/USDC", inputSymbol: "SOL", secondaryInputSymbol: "USDC", outputSymbol: "SOL/USDC", amountFormula: "borrowUsd", rangeLowFormula: "rangePct", rangeHighFormula: "rangePct", fundingSource: "borrowed", dependsOnStepId: "s3" },
        { id: "s5", protocol: "jupiter", action: "swap", title: "Buy Spot JUP via Jupiter", inputSymbol: "USDC", outputSymbol: "JUP", amountFormula: "jupUsd", fundingSource: "wallet" },
        { id: "s6", protocol: "jupiter", action: "swap", title: "Buy PAXG via Jupiter", inputSymbol: "USDC", outputSymbol: "PAXG", amountFormula: "paxgUsd", fundingSource: "wallet" },
        { id: "s7", protocol: "reserve", action: "hold", title: "Hold USDC Reserve", inputSymbol: "USDC", outputSymbol: "USDC", amountFormula: "reserveUsdcUsd", fundingSource: "wallet" },
      ],
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("mock-deepseek.local/v1/chat/completions")) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: "stop",
                message: {
                  content: JSON.stringify({
                    action: "replace",
                    reply: "Built 4-branch BlazeStake + Drift + Orca + JUP + PAXG strategy.",
                    newNodes: [
                      {
                        kind: "genui-app",
                        title: "BlazeStake + Drift + Orca + JUP + PAXG",
                        genUiApp: llmPartialSpec,
                      },
                    ],
                    followUpPrompts: ["Stress test -30%"],
                  }),
                },
              },
            ],
            usage: { prompt_tokens: 1500, completion_tokens: 700, total_tokens: 2200 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/pools")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "solana_Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
                type: "pool",
                attributes: {
                  address: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
                  name: "SOL / USDC 0.04%",
                  base_token_price_usd: "80.0",
                  price_change_percentage: { h24: "2.1" },
                  volume_usd: { h24: "89400000" },
                  reserve_in_usd: "42100000",
                  fdv_usd: "45000000000",
                  transactions: { h24: { buys: 18420, sells: 17110 } },
                },
                relationships: {
                  base_token: { data: { id: "solana_So11111111111111111111111111111111111111112" } },
                  quote_token: { data: { id: "solana_EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" } },
                  dex: { data: { id: "orca" } },
                },
              },
            ],
            included: [
              {
                id: "solana_So11111111111111111111111111111111111111112",
                type: "token",
                attributes: {
                  address: "So11111111111111111111111111111111111111112",
                  symbol: "SOL",
                  name: "Wrapped SOL",
                },
              },
              {
                id: "solana_EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
                type: "token",
                attributes: {
                  address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
                  symbol: "USDC",
                  name: "USD Coin",
                },
              },
              {
                id: "orca",
                type: "dex",
                attributes: { name: "Orca" },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ data: [], included: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    try {
      const res = await runAgentGenUi({
        prompt: bespokeChainPrompt,
        currentGraph: { nodes: [], edges: [] },
        activePoolAddress: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
        activeSpotPriceUsd: 80,
        locale: "en",
      });
      // LLM produced 0 hardErrors & 4/5 partial (including JUP), whereas local fallback drops JUP (mismatch).
      // Best-Candidate Selection MUST keep the LLM plan and NEVER blindly downgrade to fallback!
      expect(
        res.plannerSource,
        `Got local! llmCalls=${res.llmCallsUsed} notice=${JSON.stringify(res.fallbackNotice)} audit=${JSON.stringify(res.mathAudit)}`,
      ).toBe("llm");
      expect(res.fallbackNotice?.isFallback).toBe(false);
      expect(res.mathAudit?.verified).toBe(true);
      expect(res.mathAudit?.hardErrors).toEqual([]);
      expect(res.mathAudit?.semanticFidelity?.checksPassed).toBe(4);
      // Stops early in 1 LLM call (0 hardErrors, partial status -> no wasted retries)
      expect(res.llmCallsUsed).toBe(1);
    } finally {
      if (prevKey === undefined) delete process.env.LLM_API_KEY;
      else process.env.LLM_API_KEY = prevKey;
      if (prevBase === undefined) delete process.env.LLM_BASE_URL;
      else process.env.LLM_BASE_URL = prevBase;
    }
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

    // Every semantic key from semantic-fidelity.ts maps cleanly in VI & EN
    expect(humanizeChatSemanticItem("reserveBuffer (20% USDC)", "vi")).toBe("Dự phòng USDC (20% USDC)");
    expect(humanizeChatSemanticItem("reserveBuffer (20% USDC)", "en")).toBe("USDC Reserve (20% USDC)");
    expect(humanizeChatSemanticItem("allocationSplit (LP 40%)", "vi")).toBe("Tỷ trọng phân bổ nhánh (LP 40%)");
    expect(humanizeChatSemanticItem("allocationSplit (LP 40%)", "en")).toBe("Branch Allocation Split (LP 40%)");
    expect(humanizeChatSemanticItem("branchAllocations (3 legs)", "vi")).toBe("Phân bổ các nhánh (3 nhánh)");
    expect(humanizeChatSemanticItem("asset:PAXG", "vi")).toBe("Tài sản PAXG");
    expect(humanizeChatSemanticItem("asset:PAXG", "en")).toBe("Asset PAXG");
    expect(humanizeChatSemanticItem("capital ($20,000)", "vi")).toBe("Vốn ($20,000)");
    expect(humanizeChatSemanticItem("swapSharePct (50%)", "vi")).toBe("Tỷ lệ hoán đổi (50%)");
    // Unknown future camelCase key still splits cleanly (never raw camelCase!)
    expect(humanizeChatSemanticItem("futureCustomMetric (10%)", "en")).toBe("Future Custom Metric (10%)");
  });

  it("eliminates false-positive %-scale traps on dimensionless ratios/weighted averages, supports DAG dependsOnStepIds/executionEdges conservation, and prioritizes portfolio principalUsd in semantic-fidelity", () => {
    const dagWiredSpec: GenUiAppSpec = {
      version: "1.0",
      badge: "3-Branch DAG Portfolio",
      subtitle: "50% Jito->Kamino->Orca / 30% PAXG / 20% USDC Reserve",
      inputs: [
        { key: "principalUsd", label: "Principal ($)", kind: "slider", min: 1000, max: 100000, step: 1000, defaultValue: 20000, unit: "$" },
        { key: "stakePct", label: "Stake %", kind: "slider", min: 0, max: 100, step: 1, defaultValue: 50, unit: "%" },
        { key: "paxgPct", label: "PAXG %", kind: "slider", min: 0, max: 80, step: 1, defaultValue: 30, unit: "%" },
        { key: "ltvPct", label: "LTV %", kind: "slider", min: 0, max: 75, step: 1, defaultValue: 40, unit: "%" },
        { key: "liqLtvPct", label: "Liq Threshold %", kind: "slider", min: 65, max: 88, step: 1, defaultValue: 80, unit: "%" },
        { key: "shockPct", label: "SOL Shock %", kind: "slider", min: -50, max: 80, step: 1, defaultValue: 0, unit: "%" },
      ],
      computed: [
        { key: "simPrice", formula: "spotPrice * max(1 + shockPct / 100, 0.05)" },
        { key: "initialCollateralUsd", formula: "principalUsd * (stakePct / 100)" },
        { key: "paxgUsd", formula: "principalUsd * (paxgPct / 100)" },
        { key: "reserveUsd", formula: "principalUsd * max(100 - stakePct - paxgPct, 0) / 100" },
        { key: "borrowUsd", formula: "initialCollateralUsd * (ltvPct / 100)" },
        // Dimensionless % / % ratio (must NOT trigger %-scale trap!)
        { key: "liqDropBuffer", formula: "max(0, 1 - ltvPct / liqLtvPct)" },
        // Inline weighted average (must NOT trigger %-scale trap!)
        { key: "blendedYield", formula: "safeDiv(stakePct * 7 + paxgPct * 0, max(stakePct + paxgPct, 1))" },
        { key: "swapToSolUsd", formula: "borrowUsd * 0.5" },
        { key: "lpCapUsd", formula: "principalUsd * 0.48" },
        { key: "netPnlUsd", formula: "initialCollateralUsd * (shockPct / 100) + initialCollateralUsd * 0.07 * (30/365) - borrowUsd * 0.08 * (30/365)" },
      ],
      widgets: [
        {
          type: "kpi-grid",
          items: [
            { label: "Net PnL (SOL/jitoSOL/PAXG)", formula: "netPnlUsd", format: "usd_signed" },
            { label: "Liq Buffer", formula: "liqDropBuffer * 100", format: "pct" },
            { label: "Blended Yield", formula: "blendedYield", format: "pct" },
          ],
        },
        {
          type: "scenario-table",
          title: "Shock",
          rowVar: "shockPct",
          rowValues: [-35, -25, 0, 40],
          columns: [{ label: "PnL", formula: "netPnlUsd", format: "usd_signed" }],
        },
      ],
      // Wired strictly with dependsOnStepIds (plural) & executionEdges WITHOUT fundingSource or singular dependsOnStepId
      executionSteps: [
        { id: "s1", protocol: "jito", action: "stake", title: "Stake", inputSymbol: "SOL", outputSymbol: "jitoSOL", amountFormula: "initialCollateralUsd" },
        { id: "s2", protocol: "kamino", action: "borrow", title: "Borrow", inputSymbol: "jitoSOL", outputSymbol: "USDC", amountFormula: "borrowUsd", dependsOnStepIds: ["s1"] },
        { id: "s3", protocol: "jupiter", action: "swap", title: "Swap Borrowed", inputSymbol: "USDC", outputSymbol: "SOL", amountFormula: "swapToSolUsd", dependsOnStepIds: ["s2"] },
        { id: "s4", protocol: "orca", action: "lp", title: "Orca LP", inputSymbol: "SOL", secondaryInputSymbol: "USDC", outputSymbol: "SOL/USDC", amountFormula: "borrowUsd", dependsOnStepIds: ["s2", "s3"] },
        { id: "s5", protocol: "jupiter", action: "swap", title: "Buy PAXG", inputSymbol: "USDC", outputSymbol: "PAXG", amountFormula: "paxgUsd" },
        { id: "s6", protocol: "reserve", action: "hold", title: "Hold USDC", inputSymbol: "USDC", outputSymbol: "USDC", amountFormula: "reserveUsd" },
      ],
      executionEdges: [
        { id: "e1", from: "wallet_root", to: "s1", kind: "split" },
        { id: "e2", from: "s1", to: "s2", kind: "handoff" },
        { id: "e3", from: "s2", to: "s3", kind: "split" },
        { id: "e4", from: "s3", to: "s4", kind: "merge" },
        { id: "e5", from: "s2", to: "s4", kind: "merge" },
        { id: "e6", from: "wallet_root", to: "s5", kind: "split" },
        { id: "e7", from: "wallet_root", to: "s6", kind: "split" },
      ],
    };

    const audit = verifyGenUiSpecMath(dagWiredSpec, MOCK_SOL_POOL);
    expect(audit.hardErrors, `Unexpected hard errors: ${audit.hardErrors?.join("; ")}`).toEqual([]);
    expect(audit.verified).toBe(true);
    expect(audit.checksPassed).toBe(5);

    // Semantic fidelity must use principalUsd ($20k) ahead of initialCollateralUsd ($10k)
    // so lpCapUsd ($9.6k = 48% of $20k) is NOT misread as 96% of $10k!
    const sem = verifySpecSemanticFidelity(
      {
        locale: "en",
        flags: { hasLeverageOrBorrow: true, hasLiquidStaking: true, hasClmmLp: true },
        params: {
          capital: { principal: { amount: 20000, unit: "USD", denomination: "usd" }, resolvedUsd: 20000 },
          allocationLegs: [
            { kind: "stake", symbol: "jitoSOL", weightPct: 50 },
            { kind: "lp", symbol: "SOL", weightPct: 48 },
          ],
        },
      },
      dagWiredSpec,
      MOCK_SOL_POOL,
    );
    expect(sem.missingDeliverables.some((d) => d.startsWith("allocationSplit"))).toBe(false);
    expect(sem.missingDeliverables.some((d) => d.startsWith("branchAllocations"))).toBe(false);

    // >12 inputs overflow preservation: when an LLM emits 14 sliders ending in holdDays & shockPct,
    // parseAndNormalizeGenUiAppSpec keeps <=12 sliders (prioritizing sweep vars like shockPct) and
    // demotes overflow params to computed constants instead of causing Unknown identifier errors!
    const fourteenInputRaw = {
      version: "1.0",
      badge: "14-Input Multi-Branch",
      subtitle: "Tests >12 slider overflow normalization",
      inputs: [
        { key: "capitalUsd", label: "Capital", kind: "slider", min: 1000, max: 50000, step: 1000, defaultValue: 20000, unit: "$" },
        { key: "stakePct", label: "Stake", kind: "slider", min: 0, max: 100, step: 1, defaultValue: 50, unit: "%" },
        { key: "paxgPct", label: "PAXG", kind: "slider", min: 0, max: 80, step: 1, defaultValue: 30, unit: "%" },
        { key: "stakeApyPct", label: "Jito APY", kind: "slider", min: 0, max: 20, step: 0.5, defaultValue: 7, unit: "%" },
        { key: "ltvPct", label: "LTV", kind: "slider", min: 0, max: 80, step: 1, defaultValue: 40, unit: "%" },
        { key: "borrowAprPct", label: "Borrow APR", kind: "slider", min: 0, max: 30, step: 0.5, defaultValue: 8, unit: "%" },
        { key: "liqThresholdPct", label: "Liq Threshold", kind: "slider", min: 65, max: 88, step: 1, defaultValue: 80, unit: "%" },
        { key: "swapPct", label: "Swap %", kind: "slider", min: 0, max: 100, step: 1, defaultValue: 50, unit: "%" },
        { key: "rangePct", label: "Range", kind: "slider", min: 5, max: 60, step: 1, defaultValue: 15, unit: "%" },
        { key: "baseAprPct", label: "Base APR", kind: "slider", min: 5, max: 180, step: 1, defaultValue: 35, unit: "%" },
        { key: "timeInRangePct", label: "Time in Range", kind: "slider", min: 10, max: 100, step: 1, defaultValue: 75, unit: "%" },
        { key: "repayTriggerPct", label: "Repay Trigger", kind: "slider", min: 5, max: 60, step: 1, defaultValue: 25, unit: "%" },
        { key: "holdDays", label: "Hold Days", kind: "slider", min: 7, max: 180, step: 1, defaultValue: 30, unit: "d" },
        { key: "shockPct", label: "SOL Shock", kind: "slider", min: -50, max: 60, step: 1, defaultValue: 0, unit: "%" },
      ],
      computed: [
        { key: "simPrice", formula: "spotPrice * max(1 + shockPct / 100, 0.05)" },
        { key: "netPnlUsd", formula: "capitalUsd * (stakePct / 100) * ((stakeApyPct / 100) * (holdDays / 365) + shockPct / 100)" },
      ],
      widgets: [
        { type: "kpi-grid", items: [{ label: "Net PnL", formula: "netPnlUsd", format: "usd_signed" }] },
        { type: "scenario-table", title: "Shock", rowVar: "shockPct", rowValues: [-35, -25, 0, 40], columns: [{ label: "PnL", formula: "netPnlUsd", format: "usd_signed" }] },
      ],
    };
    const norm14 = parseAndNormalizeGenUiAppSpec(fourteenInputRaw);
    expect(norm14).not.toBeNull();
    expect(norm14!.inputs).toHaveLength(12);
    expect(norm14!.inputs.some((i) => i.key === "shockPct")).toBe(true);
    expect(norm14!.computed?.some((c) => c.key === "holdDays" && c.formula === "30")).toBe(true);
    const audit14 = verifyGenUiSpecMath(norm14!, MOCK_SOL_POOL);
    expect(audit14.hardErrors, `14-input overflow errors: ${audit14.hardErrors?.join("; ")}`).toEqual([]);
    expect(audit14.verified).toBe(true);
  });

  it("stops retry loop early if a repair turn regresses from 0 hardErrors to >0 hardErrors, and never leaks discarded LLM droppedElements onto a 5/5 fallback", async () => {
    // 1. Call 1: 0 hardErrors but semantic mismatch (misses Orca); Call 2 (repair): regresses to 1 hardError -> MUST stop at 2 calls and keep Call 1!
    const cleanMismatchSpec = makeBaseSpec({
      inputs: [
        { key: "capital", label: "Capital", kind: "slider", min: 500, max: 50000, step: 500, defaultValue: 10000, unit: "$" },
        { key: "apy", label: "APY", kind: "slider", min: 1, max: 50, step: 1, defaultValue: 7, unit: "%" },
      ],
      computed: [{ key: "annualYield", formula: "capital * (apy / 100)" }],
      widgets: [{ type: "kpi-grid", items: [{ label: "Yield", formula: "annualYield", format: "usd" }] }],
    });
    const regressedMathSpec = makeBaseSpec({
      computed: [{ key: "annualYield", formula: "capital * apy" }],
      widgets: [{ type: "kpi-grid", items: [{ label: "Yield", formula: "annualYield", format: "usd" }] }],
    });

    let callIdx = 0;
    const regressionFetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      callIdx += 1;
      const specToReturn = callIdx === 1 ? cleanMismatchSpec : regressedMathSpec;
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "stop",
              message: {
                content: JSON.stringify({
                  action: "replace",
                  reply: "Strategy ready.",
                  newNodes: [{ kind: "genui-app", title: "Model", genUiApp: specToReturn }],
                  followUpPrompts: ["Stress test"],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const prompt =
      "I have 100 SOL: stake SOL via Jito (7% APY), collateralize jitoSOL on Kamino to borrow USDC at 40% LTV (8% APR), swap 50% to SOL via Jupiter, and deposit Orca LP ±15%.";
    const res = await runLlmReActPlanner({
      prompt,
      currentGraph: { nodes: [], edges: [] },
      effectivePoolAddr: MOCK_SOL_POOL.address,
      activePoolMeta: MOCK_SOL_POOL,
      resolvedBoardPools: [MOCK_SOL_POOL],
      conversationHistory: [],
      runner: new AgentToolRunner(undefined, "ses_regression_stop"),
      overrides: {},
      baseUrl: "https://mock.local/v1",
      apiKey: "test-key",
      model: "deepseek-chat",
      isThinkingDisabled: true,
    });
    expect(regressionFetch).toHaveBeenCalledTimes(2);
    expect(res.llmCallsUsed).toBe(2);
    expect(res.mathAudit?.hardErrors).toEqual([]);
    expect(res.failureReason).toBe("semantic_fidelity_failed");
    vi.restoreAllMocks();

    // 2. End-to-end runAgentGenUi with forceLlmRetry: when LLM drops Jito & Kamino and 5/5 composable fallback wins,
    // fallbackNotice.droppedElements MUST NOT copy the discarded LLM's missingProtocols!
    const prevKey = process.env.LLM_API_KEY;
    const prevBase = process.env.LLM_BASE_URL;
    process.env.LLM_API_KEY = "test-key";
    process.env.LLM_BASE_URL = "https://mock-fb-clean.local/v1";
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("mock-fb-clean.local/v1/chat/completions")) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: "stop",
                message: {
                  content: JSON.stringify({
                    action: "replace",
                    reply: "Partial model.",
                    newNodes: [{ kind: "genui-app", title: "Partial", genUiApp: regressedMathSpec }],
                    followUpPrompts: ["Retry"],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/pools")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "solana_Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
                type: "pool",
                attributes: {
                  address: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
                  name: "SOL / USDC 0.04%",
                  base_token_price_usd: "80.0",
                  price_change_percentage: { h24: "2.1" },
                  volume_usd: { h24: "89400000" },
                  reserve_in_usd: "42100000",
                  fdv_usd: "45000000000",
                  transactions: { h24: { buys: 18420, sells: 17110 } },
                },
                relationships: {
                  base_token: { data: { id: "solana_So11111111111111111111111111111111111111112" } },
                  quote_token: { data: { id: "solana_EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" } },
                  dex: { data: { id: "orca" } },
                },
              },
            ],
            included: [
              {
                id: "solana_So11111111111111111111111111111111111111112",
                type: "token",
                attributes: {
                  address: "So11111111111111111111111111111111111111112",
                  symbol: "SOL",
                  name: "Wrapped SOL",
                },
              },
              {
                id: "solana_EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
                type: "token",
                attributes: {
                  address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
                  symbol: "USDC",
                  name: "USD Coin",
                },
              },
              {
                id: "orca",
                type: "dex",
                attributes: { name: "Orca" },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ data: [], included: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    try {
      const agentRes = await runAgentGenUi({
        prompt,
        currentGraph: { nodes: [], edges: [] },
        activePoolAddress: MOCK_SOL_POOL.address,
        activeSpotPriceUsd: MOCK_SOL_POOL.priceUsd,
        locale: "en",
        forceLlmRetry: true,
      });
      expect(agentRes.plannerSource).toBe("local");
      expect(agentRes.mathAudit?.verified).toBe(true);
      expect(agentRes.mathAudit?.semanticFidelity?.status).toBe("exact");
      expect(agentRes.fallbackNotice?.droppedElements).toBeUndefined();
    } finally {
      if (prevKey === undefined) delete process.env.LLM_API_KEY;
      else process.env.LLM_API_KEY = prevKey;
      if (prevBase === undefined) delete process.env.LLM_BASE_URL;
      else process.env.LLM_BASE_URL = prevBase;
    }
  });
});
