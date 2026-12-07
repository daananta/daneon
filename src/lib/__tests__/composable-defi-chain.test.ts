import { describe, expect, it } from "vitest";
import {
  buildExecutionFlowFromGenUi,
  computePipelineTotalUsdcRequired,
} from "@/lib/execution-flow";
import {
  GenUiAppSpecSchema,
  buildGenUiMarketContext,
  buildLeverageLpCashflowFallbackSpec,
  evaluateGenUiApp,
  type GenUiAppSpec,
} from "@/lib/genui-engine";
import { buildComposableDeFiChainSpec } from "@/lib/genui/composable-chain";
import { classifyPromptIntent } from "@/lib/genui/intent";
import {
  localizeGenUiSpecForLocale,
  localizeGenUiTitle,
} from "@/lib/genui/localize-spec";
import { buildMultiBranchAllocationFallbackSpec } from "@/lib/genui/presets";
import type { SolanaPool } from "@/lib/types";

const MOCK_SOL_ORCA_POOL: SolanaPool = {
  address: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
  name: "SOL / USDC",
  baseSymbol: "SOL",
  quoteSymbol: "USDC",
  baseMint: "So11111111111111111111111111111111111111112",
  quoteMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  dexId: "orca",
  dexName: "Orca Whirlpool",
  priceUsd: 60.72,
  priceChange24h: 1.8,
  volume24hUsd: 38_000_000,
  reserveUsd: 26_000_000,
  fdvUsd: 35_000_000_000,
  buys24h: 8_400,
  sells24h: 7_900,
  poolCreatedAt: "2024-01-01T00:00:00Z",
  feeTierBps: 4,
  estimatedBaseApr: 35,
  healthScore: 98,
  healthLabel: "Strong",
  isSolPaired: true,
  geckoTerminalUrl:
    "https://www.geckoterminal.com/solana/pools/Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
  jupiterSwapUrl: "https://jup.ag/swap/USDC-SOL",
};

const FOUR_STEP_VI_PROMPT =
  "Tôi có 100 SOL muốn chạy chuỗi 4 bước liên kết: Bước 1 stake 100 SOL qua Jito nhận jitoSOL (lãi 7%/năm), Bước 2 thế chấp toàn bộ jitoSOL trên Kamino vay USDC ở LTV 40% (lãi vay 8%/năm), Bước 3 dùng 50% số USDC vay được đổi sang SOL qua Jupiter, Bước 4 ghép cặp SOL và phần USDC còn lại nạp LP trên Orca khung ±15% trong 30 ngày. Tính giá thanh lý Kamino, lợi nhuận ròng 30 ngày, bảng sốc giá SOL -30% đến +40% và dựng chuỗi quy trình thực thi 4 bước nối tiếp.";

describe("buildComposableDeFiChainSpec — General Single-Source-of-Truth Composable Solana Chain", () => {
  it("builds a 5/5 AST + exact Semantic Fidelity 4-step VI chain for 100 SOL Jito -> Kamino -> Jupiter -> Orca", () => {
    const intentCtx = classifyPromptIntent(FOUR_STEP_VI_PROMPT, undefined, {
      locale: "vi",
      priceBySymbol: { SOL: MOCK_SOL_ORCA_POOL.priceUsd },
    });

    const { spec, title } = buildComposableDeFiChainSpec({
      intentCtx,
      pool: MOCK_SOL_ORCA_POOL,
      isVi: true,
    });

    expect(title).toContain("4 bước");
    expect(GenUiAppSpecSchema.safeParse(spec).success).toBe(true);

    // 1. Both 5/5 AST Math Audit AND 5/5 Prompt Semantic Fidelity must pass!
    expect(spec.mathAudit?.verified, `AST issues: ${spec.mathAudit?.issues.join("; ")}`).toBe(true);
    expect(spec.mathAudit?.checksPassed).toBe(5);
    expect(spec.mathAudit?.checksTotal).toBe(5);
    expect(
      spec.mathAudit?.semanticFidelity?.status,
      `Semantic issues: ${spec.mathAudit?.semanticFidelity?.issues.join("; ")}`,
    ).toBe("exact");
    expect(spec.mathAudit?.semanticFidelity?.checksPassed).toBe(5);
    expect(spec.mathAudit?.semanticFidelity?.checksTotal).toBe(5);
    expect(spec.mathAudit?.semanticFidelity?.missingProtocols).toEqual([]);
    expect(spec.mathAudit?.semanticFidelity?.missingParams).toEqual([]);
    expect(spec.mathAudit?.semanticFidelity?.missingDeliverables).toEqual([]);

    // 2. Exact isolated-collateral DeFi math at P0 = $60.72
    const marketCtx = buildGenUiMarketContext(MOCK_SOL_ORCA_POOL);
    const eval0 = evaluateGenUiApp(spec, undefined, marketCtx);
    expect(eval0.formulaErrors).toEqual([]);

    const P0 = MOCK_SOL_ORCA_POOL.priceUsd;
    const E0 = 100 * P0;
    const g = 1 + 0.07 * (30 / 365);
    const D0 = 0.4 * E0;
    const borrowCost = D0 * 0.08 * (30 / 365);
    const D30 = D0 + borrowCost;
    const expectedLiqPrice = D30 / (100 * g * 0.8);
    const expectedHf0 = (100 * g * P0 * 0.8) / D30;

    expect(eval0.computed.initialCollateralUsd).toBeCloseTo(E0, 2);
    expect(eval0.computed.borrowUsd).toBeCloseTo(D0, 2);
    expect(eval0.computed.borrowCostUsd).toBeCloseTo(borrowCost, 2);
    expect(eval0.computed.liquidationPrice).toBeCloseTo(expectedLiqPrice, 3);
    expect(eval0.computed.liquidationPrice / P0).toBeCloseTo(0.50041, 4);
    expect(eval0.computed.healthFactor).toBeCloseTo(expectedHf0, 3);
    expect(eval0.computed.healthFactor).toBeCloseTo(2.0, 1);

    // Zero-leakage borrow conservation & exact V3 IL = 0 at 0% shock
    expect(
      eval0.computed.lpBaseUsedUsd +
        eval0.computed.lpQuoteUsedUsd +
        eval0.computed.residualIdleUsd0,
    ).toBeCloseTo(D0, 2);
    expect(eval0.computed.ilUsd).toBe(0);
    expect(eval0.computed.ilPct).toBe(0);
    expect(eval0.computed.lpFeesUsd).toBeGreaterThan(0);
    expect(eval0.computed.effAprPct).toBeLessThan(260);
    expect(eval0.computed.txFrictionUsd).toBeCloseTo(
      eval0.computed.swapToBaseUsd * 0.0012 + 1.5,
      3,
    );
    expect(eval0.computed.netPnlUsd).toBeCloseTo(
      eval0.computed.stakingYieldUsd +
        eval0.computed.lpFeesUsd -
        borrowCost -
        eval0.computed.txFrictionUsd,
      2,
    );
    expect(eval0.computed.netPnlUsd).toBeGreaterThan(0);
    expect(eval0.computed.netRoeAprPct).toBeCloseTo(
      (eval0.computed.netPnlUsd / E0) * (365 / 30) * 100,
      2,
    );

    // 3. Shock checks: -30% (HF ~ 1.40 safe > 1, out-of-range 0% LP fees, IL < 0) & +40%
    const evalMinus30 = evaluateGenUiApp(spec, { shockPct: -30 }, marketCtx);
    expect(evalMinus30.formulaErrors).toEqual([]);
    expect(evalMinus30.computed.healthFactor).toBeCloseTo(expectedHf0 * 0.7, 2);
    expect(evalMinus30.computed.healthFactor).toBeGreaterThan(1.35);
    expect(evalMinus30.computed.liqPenaltyUsd).toBe(0);
    expect(evalMinus30.computed.lpFeesUsd).toBe(0);
    expect(evalMinus30.computed.ilPct).toBeLessThan(0);

    const evalPlus40 = evaluateGenUiApp(spec, { shockPct: 40 }, marketCtx);
    expect(evalPlus40.formulaErrors).toEqual([]);
    expect(evalPlus40.computed.lpFeesUsd).toBe(0);
    expect(evalPlus40.computed.ilPct).toBeLessThan(0);

    // 4. Widening range strictly reduces effective APR & LP fees (monotonic saturation)
    const evalRange30 = evaluateGenUiApp(spec, { rangePct: 30 }, marketCtx);
    const evalRange50 = evaluateGenUiApp(spec, { rangePct: 50 }, marketCtx);
    expect(eval0.computed.effAprPct).toBeGreaterThan(evalRange30.computed.effAprPct);
    expect(evalRange30.computed.effAprPct).toBeGreaterThan(evalRange50.computed.effAprPct);

    // 5. Dynamic slider scaling: 100 -> 200 SOL doubles USD legs & Net PnL (+ fixed $1.50 gas), preserves Liq. Price & HF
    const eval200 = evaluateGenUiApp(spec, { solQty: 200 }, marketCtx);
    expect(eval200.formulaErrors).toEqual([]);
    expect(eval200.computed.initialCollateralUsd).toBeCloseTo(E0 * 2, 1);
    expect(eval200.computed.borrowUsd).toBeCloseTo(D0 * 2, 1);
    expect(eval200.computed.netPnlUsd).toBeCloseTo(eval0.computed.netPnlUsd * 2 + 1.5, 1);
    expect(eval200.computed.liquidationPrice).toBeCloseTo(expectedLiqPrice, 3);
    expect(eval200.computed.healthFactor).toBeCloseTo(expectedHf0, 3);
    for (let i = 0; i < 4; i += 1) {
      expect(eval200.executionSteps[i].amountUsd).toBeCloseTo(
        eval0.executionSteps[i].amountUsd * 2,
        1,
      );
    }

    // Higher LTV (40% -> 60%) raises Liquidation Price ~1.5x and lowers HF; 0% LTV has 0 errors
    const evalLtv60 = evaluateGenUiApp(spec, { ltvPct: 60 }, marketCtx);
    expect(evalLtv60.computed.liquidationPrice).toBeCloseTo(expectedLiqPrice * 1.5, 2);
    expect(evalLtv60.computed.healthFactor).toBeCloseTo(expectedHf0 / 1.5, 2);
    const evalLtv0 = evaluateGenUiApp(spec, { ltvPct: 0 }, marketCtx);
    expect(evalLtv0.formulaErrors).toEqual([]);
    expect(evalLtv0.computed.healthFactor).toBe(99);
    expect(evalLtv0.computed.liquidationPrice).toBe(0);

    // 6. Shock Matrix spans -30% to +40%
    const shockTable = spec.widgets.find((w) => w.type === "scenario-table");
    expect(shockTable?.type).toBe("scenario-table");
    if (shockTable?.type === "scenario-table") {
      expect(shockTable.rowValues).toEqual([-30, -20, -15, -10, 0, 15, 30, 40]);
    }

    // 7. Exactly 4 linked execution steps with zero degenerate X -> X transfers
    expect(spec.executionSteps).toHaveLength(4);
    expect(spec.executionSteps!.map((s) => [s.protocol, s.action, s.fundingSource])).toEqual([
      ["jito", "stake", "wallet"],
      ["kamino", "borrow", "prior-step"],
      ["jupiter", "swap", "lp-prep"],
      ["orca", "lp", "borrowed"],
    ]);
    expect(spec.executionSteps![0]).toMatchObject({
      inputSymbol: "SOL",
      outputSymbol: "jitoSOL",
      tokenAmountFormula: "solQty",
      tokenAmountUnit: "SOL",
    });
    expect(spec.executionSteps![1]).toMatchObject({
      dependsOnStepId: "step_stake",
      inputSymbol: "jitoSOL",
      outputSymbol: "USDC",
      collateralSymbol: "jitoSOL",
      collateralAmountFormula: "initialCollateralUsd",
    });
    // Step 2 Kamino on staked LST collateral must NOT hardcode 1:1 solQty as jitoSOL!
    expect(spec.executionSteps![1].tokenAmountFormula).toBeUndefined();
    expect(spec.executionSteps![1].tokenAmountUnit).toBeUndefined();

    // KPI #4 is annualized Net ROE (%/yr) — distinct from KPI #2 Horizon Net PnL ($) and zero redundant filler subtitles
    const kpiGrid = spec.widgets.find((w) => w.type === "kpi-grid");
    expect(kpiGrid?.type).toBe("kpi-grid");
    if (kpiGrid?.type === "kpi-grid") {
      expect(kpiGrid.items[1].subtitle).toBeUndefined();
      expect(kpiGrid.items[3]).toMatchObject({
        label: "ROE ròng quy năm",
        formula: "netRoeAprPct",
        format: "pct_signed",
        positiveWhen: "gt0",
      });
      expect(kpiGrid.items[3].subtitle).toBeUndefined();
    }

    // Compact slider label fits 1280x760 cleanly
    expect(spec.inputs.find((i) => i.key === "swapPct")?.label).toBe(
      "Đổi USDC → SOL (Jupiter)",
    );
    expect(spec.executionSteps![2]).toMatchObject({
      dependsOnStepId: "step_borrow",
      feedsLpStepId: "step_lp",
      inputSymbol: "USDC",
      outputSymbol: "SOL",
    });
    expect(spec.executionSteps![3]).toMatchObject({
      dependsOnStepId: "step_swap",
      inputSymbol: "SOL",
      secondaryInputSymbol: "USDC",
      outputSymbol: "SOL/USDC",
    });
    for (const st of spec.executionSteps!) {
      expect(st.inputSymbol.toUpperCase()).not.toBe(st.outputSymbol.toUpperCase());
    }

    // Pipeline compilation & Demo USDC requirement must NOT double-charge borrowed USDC!
    const flow = buildExecutionFlowFromGenUi({
      genUiNode: {
        id: "node_genui_chain",
        kind: "genui-app",
        title,
        poolAddress: MOCK_SOL_ORCA_POOL.address,
        params: {
          capitalUsd: Math.round(E0),
          rangeMinPct: -15,
          rangeMaxPct: 15,
          shockPct: 0,
          hedgeShiftPct: 0,
          goldWeightPct: 0,
          usdcWeightPct: 0,
          horizonDays: 30,
        },
        genUiApp: spec,
      },
      pool: MOCK_SOL_ORCA_POOL,
      prompt: FOUR_STEP_VI_PROMPT,
      isVi: true,
    });
    expect(flow.steps.filter((s) => s.actionKind !== "audit")).toHaveLength(4);
    const totalUsdcRequired = computePipelineTotalUsdcRequired(
      flow.steps.map((step) => ({
        step,
        live: { amountUsd: step.amountUsd, active: true },
      })),
    );
    expect(totalUsdcRequired).toBeCloseTo(E0, 0);

    // 8. Zero forbidden English UI leaks in VI mode
    const viSerialized = JSON.stringify({
      badge: spec.badge,
      subtitle: spec.subtitle,
      notes: spec.notes,
      inputs: spec.inputs.map((i) => i.label),
      widgets: spec.widgets,
    });
    expect(viSerialized).not.toMatch(
      /\b(Own Equity|Leverage|CLMM Range|Borrow APR|Collateral LTV Ratio|Position Capital Structure|Borrowed Debt|Monthly Carry|Fee Carry|Net Equity|Liq\. Price|Price Shock|Borrow \+ LP Cashflow Lab)\b/i,
    );
  });

  it("generalizes to an unseen EN asymmetric Raydium chain with 0 Vietnamese leaks and 5/5 + exact audit", () => {
    const enPrompt =
      "I have 50 SOL, stake on Jito at 7.5% APY, collateralize jitoSOL on Kamino to borrow USDC at 35% LTV (6.5% borrow APR, liquidation threshold 82%), swap borrowed USDC to SOL via Jupiter, and deposit SOL/USDC LP on Raydium -10% to +20% for 60 days. Show Kamino liquidation price and shock table -25% to +35%.";
    const poolAt100: SolanaPool = {
      ...MOCK_SOL_ORCA_POOL,
      dexId: "raydium-clmm",
      dexName: "Raydium CLMM",
      priceUsd: 100,
    };

    const intentCtx = classifyPromptIntent(enPrompt, undefined, {
      locale: "en",
      priceBySymbol: { SOL: 100 },
    });
    const { spec } = buildComposableDeFiChainSpec({
      intentCtx,
      pool: poolAt100,
      isVi: false,
    });

    expect(GenUiAppSpecSchema.safeParse(spec).success).toBe(true);
    expect(spec.mathAudit?.verified, `AST issues: ${spec.mathAudit?.issues.join("; ")}`).toBe(true);
    expect(
      spec.mathAudit?.semanticFidelity?.status,
      `Semantic issues: ${spec.mathAudit?.semanticFidelity?.issues.join("; ")}`,
    ).toBe("exact");

    // Asymmetric sliders & 82% LT grounded
    expect(spec.inputs.find((i) => i.key === "solQty")?.defaultValue).toBe(50);
    expect(spec.inputs.find((i) => i.key === "stakeApyPct")?.defaultValue).toBe(7.5);
    expect(spec.inputs.find((i) => i.key === "ltvPct")?.defaultValue).toBe(35);
    expect(spec.inputs.find((i) => i.key === "borrowAprPct")?.defaultValue).toBe(6.5);
    expect(spec.inputs.find((i) => i.key === "liqThresholdPct")?.label).toBe(
      "Kamino Liq. Threshold (%)",
    );
    expect(spec.inputs.find((i) => i.key === "liqThresholdPct")?.defaultValue).toBe(82);
    expect(spec.inputs.find((i) => i.key === "lowerRangePct")?.defaultValue).toBe(10);
    expect(spec.inputs.find((i) => i.key === "upperRangePct")?.defaultValue).toBe(20);
    expect(spec.inputs.find((i) => i.key === "holdDays")?.defaultValue).toBe(60);
    expect(spec.executionSteps![3].protocol).toBe("raydium");

    // Zero Vietnamese diacritics in EN mode
    const enSerialized = JSON.stringify({
      badge: spec.badge,
      subtitle: spec.subtitle,
      notes: spec.notes,
      inputs: spec.inputs.map((i) => ({ label: i.label, unit: i.unit })),
      widgets: spec.widgets,
      steps: spec.executionSteps?.map((s) => ({ title: s.title, subtitle: s.subtitle })),
    });
    expect(enSerialized).not.toMatch(
      /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i,
    );
  });

  it("cleanly composes 2-step (Jito -> Kamino) and 3-step (Kamino -> Jupiter -> Orca) sub-topologies", () => {
    // 2-step: Jito -> Kamino (no LP)
    const twoStepPrompt =
      "Stake 50 SOL qua Jito nhận jitoSOL (lãi 7%/năm) rồi thế chấp trên Kamino vay USDC ở LTV 45% (lãi vay 8%/năm). Tính giá thanh lý Kamino và bảng sốc giá SOL -30% đến +40%.";
    const ctx2 = classifyPromptIntent(twoStepPrompt, undefined, {
      locale: "vi",
      priceBySymbol: { SOL: 100 },
    });
    const res2 = buildComposableDeFiChainSpec({
      intentCtx: ctx2,
      pool: { ...MOCK_SOL_ORCA_POOL, priceUsd: 100 },
      isVi: true,
    });
    expect(res2.spec.mathAudit?.verified, `2-step AST: ${res2.spec.mathAudit?.issues.join("; ")}`).toBe(true);
    expect(
      res2.spec.mathAudit?.semanticFidelity?.status,
      `2-step semantic: ${res2.spec.mathAudit?.semanticFidelity?.issues.join("; ")}`,
    ).toBe("exact");
    expect(res2.spec.executionSteps?.map((s) => s.protocol)).toEqual(["jito", "kamino"]);

    // 3-step: Kamino -> Jupiter -> Orca (no Jito)
    const threeStepPrompt =
      "Tôi có 100 SOL: Bước 1 thế chấp SOL trên Kamino vay USDC ở LTV 40% (lãi vay 8%/năm), Bước 2 dùng 50% số USDC vay được đổi sang SOL qua Jupiter, Bước 3 nạp LP trên Orca khung ±15% trong 30 ngày. Tính giá thanh lý Kamino.";
    const ctx3 = classifyPromptIntent(threeStepPrompt, undefined, {
      locale: "vi",
      priceBySymbol: { SOL: 100 },
    });
    const res3 = buildComposableDeFiChainSpec({
      intentCtx: ctx3,
      pool: { ...MOCK_SOL_ORCA_POOL, priceUsd: 100 },
      isVi: true,
    });
    expect(res3.spec.mathAudit?.verified, `3-step AST: ${res3.spec.mathAudit?.issues.join("; ")}`).toBe(true);
    expect(
      res3.spec.mathAudit?.semanticFidelity?.status,
      `3-step semantic: ${res3.spec.mathAudit?.semanticFidelity?.issues.join("; ")}`,
    ).toBe("exact");
    expect(res3.spec.executionSteps?.map((s) => s.protocol)).toEqual([
      "kamino",
      "jupiter",
      "orca",
    ]);
    // 1:1 SOL collateral without staking keeps tokenAmountUnit: "SOL"
    expect(res3.spec.executionSteps![0].tokenAmountUnit).toBe("SOL");
  });

  it("handles PAXG gold shield drill-down ('$6,193 jitoSOL ±15% + 25% PAXG') and borrowed-pool LP+PAXG breakdown accurately", () => {
    // Case A: Exact repro prompt from '+ Phòng vệ Vàng PAXG' drill-down button
    const paxgDrillDownPrompt =
      "Từ kế hoạch $6,193 jitoSOL ±15% trong 30 ngày, chia thêm 25% sang khiên phòng vệ vàng PAXG và xây chuỗi thực thi nhiều bước.";
    const poolAt6193: SolanaPool = { ...MOCK_SOL_ORCA_POOL, priceUsd: 61.93 };
    const ctxDrill = classifyPromptIntent(paxgDrillDownPrompt, undefined, {
      locale: "vi",
      priceBySymbol: { SOL: 61.93 },
    });
    const resDrill = buildComposableDeFiChainSpec({
      intentCtx: ctxDrill,
      pool: poolAt6193,
      isVi: true,
    });

    expect(GenUiAppSpecSchema.safeParse(resDrill.spec).success).toBe(true);
    expect(
      resDrill.spec.mathAudit?.verified,
      `PAXG drill-down AST: ${resDrill.spec.mathAudit?.issues.join("; ")}`,
    ).toBe(true);
    expect(
      resDrill.spec.mathAudit?.semanticFidelity?.status,
      `PAXG drill-down semantic: ${resDrill.spec.mathAudit?.semanticFidelity?.issues.join("; ")}`,
    ).toBe("exact");

    // Principal must be ~100 SOL (~$6,193), NEVER 193 SOL!
    expect(resDrill.spec.inputs.find((i) => i.key === "solQty")?.defaultValue).toBe(100);
    expect(resDrill.spec.inputs.find((i) => i.key === "paxgPct")?.defaultValue).toBe(25);

    const evalDrill = evaluateGenUiApp(
      resDrill.spec,
      undefined,
      buildGenUiMarketContext(poolAt6193),
    );
    expect(evalDrill.formulaErrors).toEqual([]);
    expect(evalDrill.computed.initialCollateralUsd).toBeCloseTo(6_193, 0);
    expect(evalDrill.computed.paxgCapUsd).toBeCloseTo(6_193 * 0.25, 1);
    expect(evalDrill.computed.lpPrincipalUsd).toBeCloseTo(6_193 * 0.75, 1);

    // Breakdown MUST include BOTH Orca LP (75%) and PAXG Shield (25%) summing to 100%
    const drillBreakdown = evalDrill.widgets.find((w) => w.type === "breakdown");
    expect(drillBreakdown?.type).toBe("breakdown");
    if (drillBreakdown?.type === "breakdown") {
      expect(drillBreakdown.items).toHaveLength(2);
      expect(drillBreakdown.items[0].sharePct).toBeCloseTo(75, 0);
      expect(drillBreakdown.items[1].sharePct).toBeCloseTo(25, 0);
    }

    // Zero degenerate jitoSOL -> jitoSOL transfer!
    for (const st of resDrill.spec.executionSteps ?? []) {
      expect(st.inputSymbol.toUpperCase()).not.toBe(st.outputSymbol.toUpperCase());
    }

    // Case B: Full leveraged 4-step chain + 25% PAXG shield from borrowed USDC
    const borrowedPaxgPrompt =
      "Tôi có 100 SOL: Bước 1 stake 100 SOL qua Jito (lãi 7%/năm), Bước 2 thế chấp jitoSOL trên Kamino vay USDC ở LTV 40% (lãi vay 8%/năm), chia thêm 25% sang khiên phòng vệ vàng PAXG, Bước 3 dùng 50% phần còn lại đổi sang SOL qua Jupiter, Bước 4 nạp LP trên Orca khung ±15% trong 30 ngày. Tính giá thanh lý Kamino và bảng sốc giá SOL -30% đến +40%.";
    const ctxLevPaxg = classifyPromptIntent(borrowedPaxgPrompt, undefined, {
      locale: "vi",
      priceBySymbol: { SOL: 100 },
    });
    const resLevPaxg = buildComposableDeFiChainSpec({
      intentCtx: ctxLevPaxg,
      pool: { ...MOCK_SOL_ORCA_POOL, priceUsd: 100 },
      isVi: true,
    });

    expect(GenUiAppSpecSchema.safeParse(resLevPaxg.spec).success).toBe(true);
    expect(resLevPaxg.spec.inputs.length).toBeLessThanOrEqual(12);
    expect(
      resLevPaxg.spec.mathAudit?.verified,
      `Borrowed PAXG AST: ${resLevPaxg.spec.mathAudit?.issues.join("; ")}`,
    ).toBe(true);
    expect(
      resLevPaxg.spec.mathAudit?.semanticFidelity?.status,
      `Borrowed PAXG semantic: ${resLevPaxg.spec.mathAudit?.semanticFidelity?.issues.join("; ")}`,
    ).toBe("exact");

    const evalLevPaxg = evaluateGenUiApp(
      resLevPaxg.spec,
      undefined,
      buildGenUiMarketContext({ ...MOCK_SOL_ORCA_POOL, priceUsd: 100 }),
    );
    const levBreakdown = evalLevPaxg.widgets.find((w) => w.type === "breakdown");
    expect(levBreakdown?.type).toBe("breakdown");
    if (levBreakdown?.type === "breakdown") {
      // Must include Orca LP (~70%) + PAXG Shield (25%) + Residual USDC (~5%) = 100% of borrowed USDC
      expect(levBreakdown.items).toHaveLength(3);
      expect(levBreakdown.items[0].label).toContain("LP Orca");
      expect(levBreakdown.items[0].sharePct).toBeGreaterThan(65);
      expect(levBreakdown.items[1].label).toContain("PAXG");
      expect(levBreakdown.items[1].sharePct).toBeCloseTo(25, 0);
      expect(levBreakdown.items[2].sharePct).toBeCloseTo(100 - levBreakdown.items[0].sharePct - 25, 1);
      const totalShare = levBreakdown.items.reduce((acc, it) => acc + it.sharePct, 0);
      expect(totalShare).toBeCloseTo(100, 1);
    }
  });

  it("round-trips VI <-> EN mid-session localization across all composable chain fields without leaks or formula mutations", () => {
    const collectVisibleText = (spec: GenUiAppSpec, title: string): string[] => {
      const texts: string[] = [title, spec.badge, spec.subtitle];
      if (spec.notes) texts.push(spec.notes);
      for (const inp of spec.inputs) {
        texts.push(inp.label);
        if (inp.unit) texts.push(inp.unit);
      }
      for (const w of spec.widgets) {
        if (w.type === "kpi-grid") {
          if (w.title) texts.push(w.title);
          for (const it of w.items) {
            texts.push(it.label);
            if (it.subtitle) texts.push(it.subtitle);
          }
        } else if (w.type === "alert") {
          texts.push(w.title, w.message);
        } else if (w.type === "gauge") {
          texts.push(w.label);
          if (w.caption) texts.push(w.caption);
        } else if (w.type === "chart") {
          texts.push(w.title);
          if (w.xLabel) texts.push(w.xLabel);
          if (w.referenceXLabel) texts.push(w.referenceXLabel);
          for (const s of w.series) texts.push(s.label);
        } else if (w.type === "breakdown") {
          texts.push(w.title);
          for (const it of w.items) texts.push(it.label);
        } else if (w.type === "scenario-table") {
          texts.push(w.title);
          if (w.rowLabel) texts.push(w.rowLabel);
          for (const c of w.columns) texts.push(c.label);
        }
      }
      for (const step of spec.executionSteps ?? []) {
        texts.push(step.title);
        if (step.subtitle) texts.push(step.subtitle);
      }
      return texts;
    };

    const VI_DIACRITICS_RE =
      /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;
    const EN_LEFTOVERS_RE =
      /\b(Initial \w+ Principal|Staking APY|Borrow LTV|Borrow APR|Liquidation Threshold|Depeg Stress|Time in Range|Swap Split|CLMM LP Range|LP Lower Bound|LP Upper Bound|Pool Reference APR|Simulation Horizon|Price Shock|Composable Chain|Liquidation Price|Isolated \w+ collateral|Horizon Net PnL|Net ROE|On equity|Net Carry|Liquidation Risk Alert|Borrowed Capital Idle Outside LP|Over 20% of borrowed|Total Weights Exceed 100%|Combined Spot \+ LP weights|Accrued Collateral LTV|Liquidation triggers|Net PnL Curve|Hold \w+ Only|Full-Chain Capital Structure|Net Unencumbered Collateral|Borrowed \w+ Deployed|Collateral & Debt Structure|Price Shock Matrix|vs Hold|Stake \w+ via|Earn liquid staking|Collateralize|Post isolated|Swap \w+ to \w+ via|Convert the chosen share|Deposit \S+ CLMM LP on|Pair \w+ and remaining|strictly isolated from|Step Chain)\b/i;

    // 1. VI -> EN on 4-step Jito -> Kamino -> Jupiter -> Orca chain
    const viCtx4 = classifyPromptIntent(FOUR_STEP_VI_PROMPT, undefined, {
      locale: "vi",
      priceBySymbol: { SOL: MOCK_SOL_ORCA_POOL.priceUsd },
    });
    const viBuilt4 = buildComposableDeFiChainSpec({
      intentCtx: viCtx4,
      pool: MOCK_SOL_ORCA_POOL,
      isVi: true,
    });
    const enFromViSpec4 = localizeGenUiSpecForLocale(viBuilt4.spec, "en");
    const enFromViTitle4 = localizeGenUiTitle(viBuilt4.title, "en");

    expect(enFromViTitle4).toBe("4-Step Chain · Jito → Kamino → Jupiter → Orca");
    expect(enFromViSpec4.computed).toEqual(viBuilt4.spec.computed);
    expect(enFromViSpec4.executionSteps?.map((s) => [s.inputSymbol, s.outputSymbol, s.amountFormula])).toEqual(
      viBuilt4.spec.executionSteps?.map((s) => [s.inputSymbol, s.outputSymbol, s.amountFormula]),
    );
    const enTexts4 = collectVisibleText(enFromViSpec4, enFromViTitle4);
    for (const txt of enTexts4) {
      expect(txt, `Unexpected VI diacritic in EN text: "${txt}"`).not.toMatch(VI_DIACRITICS_RE);
    }
    expect(enFromViSpec4.badge).toContain("Jito → Kamino → Jupiter → Orca");

    // 2. VI -> EN on 2-step Jito -> Kamino chain (covers Collateral & Debt breakdown branch)
    const twoStepVi =
      "Stake 50 SOL qua Jito nhận jitoSOL (lãi 7%/năm) rồi thế chấp trên Kamino vay USDC ở LTV 45% (lãi vay 8%/năm). Tính giá thanh lý Kamino và bảng sốc giá SOL -30% đến +40%.";
    const viBuilt2 = buildComposableDeFiChainSpec({
      intentCtx: classifyPromptIntent(twoStepVi, undefined, {
        locale: "vi",
        priceBySymbol: { SOL: 100 },
      }),
      pool: { ...MOCK_SOL_ORCA_POOL, priceUsd: 100 },
      isVi: true,
    });
    const enFromViSpec2 = localizeGenUiSpecForLocale(viBuilt2.spec, "en");
    const enFromViTitle2 = localizeGenUiTitle(viBuilt2.title, "en");
    expect(enFromViTitle2).toBe("2-Step Chain · Jito → Kamino");
    for (const txt of collectVisibleText(enFromViSpec2, enFromViTitle2)) {
      expect(txt, `Unexpected VI diacritic in 2-step EN text: "${txt}"`).not.toMatch(VI_DIACRITICS_RE);
    }

    // 3. VI -> EN on upgraded bilingual buildLeverageLpCashflowFallbackSpec(pool, true)
    const levVi = buildLeverageLpCashflowFallbackSpec(MOCK_SOL_ORCA_POOL, true);
    const levEnFromVi = localizeGenUiSpecForLocale(levVi, "en");
    for (const txt of collectVisibleText(levEnFromVi, localizeGenUiTitle("Phòng thí nghiệm Vay & Dòng tiền LP SOL", "en"))) {
      expect(txt, `Unexpected VI diacritic in leverage EN text: "${txt}"`).not.toMatch(VI_DIACRITICS_RE);
    }

    // 4. EN -> VI on unseen EN asymmetric 4-step Jito -> Kamino -> Jupiter -> Raydium chain
    const enAsymPrompt =
      "I have 50 SOL, stake on Jito at 7.5% APY, collateralize jitoSOL on Kamino to borrow USDC at 35% LTV (6.5% borrow APR, liquidation threshold 82%), swap borrowed USDC to SOL via Jupiter, and deposit SOL/USDC LP on Raydium -10% to +20% for 60 days. Show Kamino liquidation price and shock table -25% to +35%.";
    const raydiumPool: SolanaPool = {
      ...MOCK_SOL_ORCA_POOL,
      dexId: "raydium-clmm",
      dexName: "Raydium CLMM",
      priceUsd: 100,
    };
    const enBuilt = buildComposableDeFiChainSpec({
      intentCtx: classifyPromptIntent(enAsymPrompt, undefined, {
        locale: "en",
        priceBySymbol: { SOL: 100 },
      }),
      pool: raydiumPool,
      isVi: false,
    });
    const viFromEnSpec = localizeGenUiSpecForLocale(enBuilt.spec, "vi");
    const viFromEnTitle = localizeGenUiTitle(enBuilt.title, "vi");

    expect(viFromEnTitle).toBe("Chuỗi 4 bước · Jito → Kamino → Jupiter → Raydium");
    expect(viFromEnSpec.computed).toEqual(enBuilt.spec.computed);
    for (const txt of collectVisibleText(viFromEnSpec, viFromEnTitle)) {
      expect(txt, `Unexpected EN UI phrase in VI text: "${txt}"`).not.toMatch(EN_LEFTOVERS_RE);
    }
    expect(viFromEnSpec.badge).toBe("Chuỗi Jito → Kamino → Jupiter → Raydium");

    // 5. EN -> VI on symmetric 4-step chain (double round-trip vi -> en -> vi)
    const viRoundTrip4 = localizeGenUiSpecForLocale(enFromViSpec4, "vi");
    const viRoundTripTitle4 = localizeGenUiTitle(enFromViTitle4, "vi");
    expect(viRoundTripTitle4).toBe(viBuilt4.title);
    for (const txt of collectVisibleText(viRoundTrip4, viRoundTripTitle4)) {
      expect(txt, `Unexpected EN UI phrase in round-trip VI text: "${txt}"`).not.toMatch(EN_LEFTOVERS_RE);
    }

    // 6. PAXG gold shield drill-down tab title VI <-> EN round-trip
    const paxgTitleEn = localizeGenUiTitle("Chuỗi 3 bước + Khiên vàng PAXG 25%", "en");
    expect(paxgTitleEn).toBe("3-Step Chain + 25% PAXG Gold Shield");
    expect(paxgTitleEn).not.toMatch(VI_DIACRITICS_RE);
    expect(localizeGenUiTitle(paxgTitleEn, "vi")).toBe("Chuỗi 3 bước + Khiên vàng PAXG 25%");

    // 7. Multi-branch preset (>100% alert included) VI <-> EN round-trip
    const mbVi = buildMultiBranchAllocationFallbackSpec({
      prompt: "Chia $5,000: 60% Spot SOL và 40% LP Orca ±15% trong 30 ngày",
      pool: MOCK_SOL_ORCA_POOL,
      capitalUsd: 5_000,
      rangeMinPct: -15,
      rangeMaxPct: 15,
      horizonDays: 30,
      isVi: true,
    });
    const mbEnFromVi = localizeGenUiSpecForLocale(mbVi.spec, "en");
    for (const txt of collectVisibleText(mbEnFromVi, localizeGenUiTitle(mbVi.title, "en"))) {
      expect(txt, `Unexpected VI diacritic in multi-branch EN text: "${txt}"`).not.toMatch(
        VI_DIACRITICS_RE,
      );
    }
    const mbViRoundTrip = localizeGenUiSpecForLocale(mbEnFromVi, "vi");
    for (const txt of collectVisibleText(mbViRoundTrip, localizeGenUiTitle(mbVi.title, "vi"))) {
      expect(txt, `Unexpected EN UI phrase in multi-branch VI text: "${txt}"`).not.toMatch(
        EN_LEFTOVERS_RE,
      );
    }
  });

  it("models Wave 4 pro-trader quant realism: Time-in-Range %, LST depeg stress, 50% borrow APR stress, tx friction, idle borrow alert, Net ROE KPI, and multi-branch >100% alert", () => {
    const intentCtx = classifyPromptIntent(FOUR_STEP_VI_PROMPT, undefined, {
      locale: "vi",
      priceBySymbol: { SOL: MOCK_SOL_ORCA_POOL.priceUsd },
    });
    const { spec } = buildComposableDeFiChainSpec({
      intentCtx,
      pool: MOCK_SOL_ORCA_POOL,
      isVi: true,
    });
    const marketCtx = buildGenUiMarketContext(MOCK_SOL_ORCA_POOL);

    // 1. Time-in-Range % slider defaults to 75% (step 1) and scales LP fees linearly
    const tirInput = spec.inputs.find((i) => i.key === "timeInRangePct");
    expect(tirInput).toMatchObject({
      label: "Thời gian trong khung (%)",
      min: 10,
      max: 100,
      step: 1,
      defaultValue: 75,
      unit: "%",
    });
    const evalTir50 = evaluateGenUiApp(spec, { timeInRangePct: 50 }, marketCtx);
    const evalTir100 = evaluateGenUiApp(spec, { timeInRangePct: 100 }, marketCtx);
    expect(evalTir50.formulaErrors).toEqual([]);
    expect(evalTir100.formulaErrors).toEqual([]);
    expect(evalTir100.computed.lpFeesUsd).toBeGreaterThan(0);
    expect(evalTir50.computed.lpFeesUsd).toBeCloseTo(evalTir100.computed.lpFeesUsd * 0.5, 4);

    // 2. LST Depeg Stress slider (0..10%, step 0.5) raises liquidationPrice & lowers healthFactor
    const depegInput = spec.inputs.find((i) => i.key === "lstDepegPct");
    expect(depegInput).toMatchObject({
      label: "Lệch neo jitoSOL (%)",
      min: 0,
      max: 10,
      step: 0.5,
      defaultValue: 0,
      unit: "%",
    });
    const evalDepeg0 = evaluateGenUiApp(spec, { lstDepegPct: 0 }, marketCtx);
    const evalDepeg5 = evaluateGenUiApp(spec, { lstDepegPct: 5 }, marketCtx);
    expect(evalDepeg5.formulaErrors).toEqual([]);
    expect(evalDepeg5.computed.liquidationPrice).toBeCloseTo(
      evalDepeg0.computed.liquidationPrice / 0.95,
      4,
    );
    expect(evalDepeg5.computed.healthFactor).toBeCloseTo(
      evalDepeg0.computed.healthFactor * 0.95,
      4,
    );
    expect(evalDepeg5.computed.liquidationPrice).toBeGreaterThan(
      evalDepeg0.computed.liquidationPrice,
    );
    expect(evalDepeg5.computed.healthFactor).toBeLessThan(evalDepeg0.computed.healthFactor);

    // Dynamic symbol adaptation for Marinade mSOL
    const msolPrompt =
      "Stake 100 SOL via Marinade for mSOL at 7% APY, collateralize mSOL on Kamino to borrow USDC at 40% LTV (8% borrow APR), swap 50% via Jupiter and LP on Orca ±15% for 30 days.";
    const msolBuilt = buildComposableDeFiChainSpec({
      intentCtx: classifyPromptIntent(msolPrompt, undefined, {
        locale: "en",
        priceBySymbol: { SOL: MOCK_SOL_ORCA_POOL.priceUsd },
      }),
      pool: MOCK_SOL_ORCA_POOL,
      isVi: false,
    });
    expect(msolBuilt.spec.inputs.find((i) => i.key === "lstDepegPct")?.label).toBe(
      "mSOL Depeg Stress (%)",
    );
    expect(msolBuilt.spec.mathAudit?.verified).toBe(true);

    // 3. Kamino Borrow APR ceiling raised to >= 50% (step 0.5) for utilization-kink stress
    const borrowAprInput = spec.inputs.find((i) => i.key === "borrowAprPct");
    expect(borrowAprInput?.max).toBeGreaterThanOrEqual(50);
    expect(borrowAprInput?.step).toBe(0.5);
    const evalBorrow35 = evaluateGenUiApp(spec, { borrowAprPct: 35 }, marketCtx);
    expect(evalBorrow35.formulaErrors).toEqual([]);
    expect(evalBorrow35.computed.borrowCostUsd).toBeGreaterThan(
      evalDepeg0.computed.borrowCostUsd * 4,
    );

    // 4. Tx friction (0.12% swap/PAXG + $1.50 gas/Jito tip) deducted cleanly from netPnlUsd
    expect(evalDepeg0.computed.txFrictionUsd).toBeCloseTo(
      evalDepeg0.computed.swapToBaseUsd * 0.0012 + 1.5,
      4,
    );
    const grossEquity0 =
      evalDepeg0.computed.kaminoNetEquityUsd + evalDepeg0.computed.lpNetValUsd;
    expect(evalDepeg0.computed.totalEquityUsd).toBeCloseTo(
      grossEquity0 - evalDepeg0.computed.txFrictionUsd,
      4,
    );

    // 5. Idle Borrowed Capital warning alert triggers at swapPct = 95% and stays off at swapPct = 50%
    const findIdleAlert = (ev: ReturnType<typeof evaluateGenUiApp>) =>
      ev.widgets.find(
        (w) => w.type === "alert" && w.title === "Vốn vay nằm ngoài pool LP",
      );
    const idleAlertDefault = findIdleAlert(evalDepeg0);
    expect(idleAlertDefault?.type).toBe("alert");
    if (idleAlertDefault?.type === "alert") {
      expect(idleAlertDefault.active).toBe(false);
      expect(idleAlertDefault.severity).toBe("warning");
    }
    const evalSwap95 = evaluateGenUiApp(spec, { swapPct: 95 }, marketCtx);
    expect(evalSwap95.formulaErrors).toEqual([]);
    expect(evalSwap95.computed.idleBorrowPct).toBeGreaterThan(80);
    const idleAlertSpec = spec.widgets.find(
      (w) => w.type === "alert" && w.conditionFormula === "idleBorrowPct >= 20",
    );
    expect(idleAlertSpec).toMatchObject({
      type: "alert",
      severity: "warning",
      metricFormula: "idleBorrowPct",
      metricFormat: "pct",
    });
    const idleAlertSwap95 = findIdleAlert(evalSwap95);
    expect(idleAlertSwap95?.type).toBe("alert");
    if (idleAlertSwap95?.type === "alert") {
      expect(idleAlertSwap95.active).toBe(true);
      expect(idleAlertSwap95.metricValue).toBeCloseTo(evalSwap95.computed.idleBorrowPct, 2);
      expect(idleAlertSwap95.metricFormatted).toMatch(/%$/);
    }

    // 6. KPI #4 is annualized Net ROE (pct_signed) in both VI and EN
    const enBuilt4 = buildComposableDeFiChainSpec({
      intentCtx,
      pool: MOCK_SOL_ORCA_POOL,
      isVi: false,
    });
    const enKpi = enBuilt4.spec.widgets.find((w) => w.type === "kpi-grid");
    expect(enKpi?.type).toBe("kpi-grid");
    if (enKpi?.type === "kpi-grid") {
      expect(enKpi.items[3]).toMatchObject({
        label: "Net ROE (%/yr)",
        formula: "netRoeAprPct",
        format: "pct_signed",
        positiveWhen: "gt0",
      });
      expect(enKpi.items[3].subtitle).toBeUndefined();
    }

    // 7. Multi-branch preset >100% auto-normalization warning alert
    const multiBranch = buildMultiBranchAllocationFallbackSpec({
      prompt: "Chia $5,000: 60% Spot SOL và 40% LP Orca ±15% trong 30 ngày",
      pool: MOCK_SOL_ORCA_POOL,
      capitalUsd: 5_000,
      rangeMinPct: -15,
      rangeMaxPct: 15,
      horizonDays: 30,
      isVi: true,
    });
    expect(GenUiAppSpecSchema.safeParse(multiBranch.spec).success).toBe(true);
    expect(
      multiBranch.spec.mathAudit?.verified,
      `Multi-branch AST issues: ${multiBranch.spec.mathAudit?.issues.join("; ")}`,
    ).toBe(true);
    expect(multiBranch.spec.mathAudit?.checksPassed).toBe(5);

    const mbOk = evaluateGenUiApp(multiBranch.spec, { spotPct: 60, lpPct: 40 }, marketCtx);
    const mbOver = evaluateGenUiApp(multiBranch.spec, { spotPct: 70, lpPct: 50 }, marketCtx);
    expect(mbOk.formulaErrors).toEqual([]);
    expect(mbOver.formulaErrors).toEqual([]);

    const mbAlertSpec = multiBranch.spec.widgets.find(
      (w) => w.type === "alert" && w.conditionFormula === "spotPct + lpPct > 100",
    );
    expect(mbAlertSpec).toMatchObject({
      type: "alert",
      severity: "warning",
      metricFormula: "spotPct + lpPct",
      metricFormat: "pct",
    });
    const mbAlertOk = mbOk.widgets.find((w) => w.type === "alert");
    const mbAlertOver = mbOver.widgets.find((w) => w.type === "alert");
    expect(mbAlertOk?.type).toBe("alert");
    expect(mbAlertOver?.type).toBe("alert");
    if (mbAlertOk?.type === "alert" && mbAlertOver?.type === "alert") {
      expect(mbAlertOk.active).toBe(false);
      expect(mbAlertOver.active).toBe(true);
      expect(mbAlertOver.severity).toBe("warning");
      expect(mbAlertOver.metricValue).toBe(120);
      expect(mbAlertOver.metricFormatted).toMatch(/^120(?:\.0)?%$/);
    }
  });
});
