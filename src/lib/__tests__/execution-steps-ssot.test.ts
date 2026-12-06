import { describe, expect, it } from "vitest";
import {
  buildExecutionFlowFromGenUi,
  computePipelineTotalUsdcRequired,
  KNOWN_SYMBOL_MINTS,
  NVDAX_SOLANA_MINT,
  PAXG_SOLANA_MINT,
  resolveLiveStepMetrics,
} from "@/lib/execution-flow";
import {
  buildGenUiMarketContext,
  evaluateGenUiApp,
  parseAndNormalizeGenUiAppSpec,
  type GenUiAppSpec,
} from "@/lib/genui-engine";
import {
  isHistoricalBacktestPrompt,
  isMultiBranchAllocationPrompt,
  isUnleveragedLpVsHodlPrompt,
} from "@/lib/genui/intent";
import { computeClmmBaseWeight } from "@/lib/harness/quant-calculator";
import { verifyGenUiSpecMath } from "@/lib/harness/math-verifier";
import { isExpectedPublicDryRunQuoteVerified } from "@/lib/protocol-simulate";
import { SOL_MINT, USDC_MINT } from "@/lib/solana-onchain";
import type { SolanaPool } from "@/lib/types";
import { DEFAULT_NODE_PARAMS, type WhiteboardNodeItem } from "@/whiteboard/types";

const MOCK_SOL_POOL: SolanaPool = {
  address: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
  name: "SOL / USDC",
  baseSymbol: "SOL",
  quoteSymbol: "USDC",
  baseMint: SOL_MINT,
  quoteMint: USDC_MINT,
  dexId: "orca",
  dexName: "Orca",
  feeTierBps: 4,
  priceUsd: 85,
  priceChange24h: 2.1,
  volume24hUsd: 80_000_000,
  reserveUsd: 24_000_000,
  fdvUsd: 45_000_000_000,
  buys24h: 42000,
  sells24h: 39000,
  poolCreatedAt: "2023-01-01T00:00:00Z",
  estimatedBaseApr: 45,
  healthScore: 95,
  healthLabel: "Strong",
  geckoTerminalUrl: "https://www.geckoterminal.com/solana/pools/Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
  jupiterSwapUrl: "https://jup.ag",
  isSolPaired: false,
};

function makeSpotLpPaxgSpec(): GenUiAppSpec {
  return {
    version: "1.0",
    badge: "SOL Spot + Orca LP + PAXG",
    subtitle: "3-leg portfolio allocation with exact V3 CLMM prep swap",
    inputs: [
      { key: "capitalUsd", label: "Tổng vốn ($)", kind: "slider", min: 500, max: 50_000, step: 500, defaultValue: 5_000, unit: "$" },
      { key: "spotWeightPct", label: "Spot SOL (%)", kind: "slider", min: 0, max: 100, step: 5, defaultValue: 50, unit: "%" },
      { key: "lpWeightPct", label: "LP Orca (%)", kind: "slider", min: 0, max: 100, step: 5, defaultValue: 30, unit: "%" },
      { key: "lowerRangePct", label: "Biên dưới -(%)", kind: "slider", min: 5, max: 50, step: 5, defaultValue: 15, unit: "%" },
      { key: "upperRangePct", label: "Biên trên +(%)", kind: "slider", min: 5, max: 80, step: 5, defaultValue: 25, unit: "%" },
    ],
    computed: [
      { key: "wSum", formula: "max(spotWeightPct + lpWeightPct, 100)" },
      { key: "effSpotPct", formula: "safeDiv(spotWeightPct * 100, wSum)" },
      { key: "effLpPct", formula: "safeDiv(lpWeightPct * 100, wSum)" },
      { key: "effPaxgPct", formula: "max(0, 100 - effSpotPct - effLpPct)" },
      { key: "spotUsd", formula: "capitalUsd * (effSpotPct / 100)" },
      { key: "lpCapitalUsd", formula: "capitalUsd * (effLpPct / 100)" },
      { key: "paxgUsd", formula: "capitalUsd * (effPaxgPct / 100)" },
      {
        key: "lpBaseWeight",
        formula:
          "safeDiv(1 - safeDiv(1, sqrt(1 + upperRangePct / 100)), max((1 - safeDiv(1, sqrt(1 + upperRangePct / 100))) + (1 - sqrt(max(1 - lowerRangePct / 100, 0.05))), 0.0001))",
      },
      { key: "lpBaseUsd", formula: "lpCapitalUsd * lpBaseWeight" },
    ],
    widgets: [
      {
        type: "kpi-grid",
        title: "Phân bổ 3 nhánh",
        items: [
          { label: "Spot SOL", formula: "spotUsd", format: "usd" },
          { label: "LP Orca", formula: "lpCapitalUsd", format: "usd" },
          { label: "Vàng PAXG", formula: "paxgUsd", format: "usd" },
        ],
      },
    ],
    executionSteps: [
      {
        id: "step_spot_sol",
        protocol: "jupiter",
        action: "swap",
        title: "Mua Spot SOL qua Jupiter",
        inputSymbol: "USDC",
        outputSymbol: "SOL",
        amountFormula: "spotUsd",
        conditionFormula: "spotUsd >= 1",
      },
      {
        id: "step_lp_prep",
        protocol: "jupiter",
        action: "swap",
        title: "Mua SOL chuẩn bị cho nhánh LP Orca",
        inputSymbol: "USDC",
        outputSymbol: "SOL",
        amountFormula: "lpBaseUsd",
        conditionFormula: "lpBaseUsd >= 1",
        feedsLpStepId: "step_lp_orca",
      },
      {
        id: "step_lp_orca",
        protocol: "orca",
        action: "lp",
        title: "Nạp CLMM LP SOL/USDC trên Orca",
        inputSymbol: "USDC",
        outputSymbol: "SOL",
        amountFormula: "lpCapitalUsd",
        rangeLowFormula: "lowerRangePct",
        rangeHighFormula: "upperRangePct",
        conditionFormula: "lpCapitalUsd >= 1",
      },
      {
        id: "step_paxg_hedge",
        protocol: "jupiter",
        action: "swap",
        title: "Mua Vàng PAXG phòng thủ",
        inputSymbol: "USDC",
        outputSymbol: "PAXG",
        amountFormula: "paxgUsd",
        conditionFormula: "paxgUsd >= 1",
      },
    ],
  };
}

function makeJupNvdaxUsdcSpec(): GenUiAppSpec {
  return {
    version: "1.0",
    badge: "JUP + NVDAx + USDC Reserve",
    subtitle: "Multi-asset allocation with cash reserve leg",
    inputs: [
      { key: "capitalUsd", label: "Tổng vốn ($)", kind: "slider", min: 500, max: 50_000, step: 500, defaultValue: 4_000, unit: "$" },
      { key: "jupPct", label: "Tỷ trọng JUP (%)", kind: "slider", min: 0, max: 100, step: 5, defaultValue: 40, unit: "%" },
      { key: "nvdaxPct", label: "Tỷ trọng NVDAx (%)", kind: "slider", min: 0, max: 100, step: 5, defaultValue: 40, unit: "%" },
    ],
    computed: [
      { key: "wSum", formula: "max(jupPct + nvdaxPct, 100)" },
      { key: "effJupPct", formula: "safeDiv(jupPct * 100, wSum)" },
      { key: "effNvdaxPct", formula: "safeDiv(nvdaxPct * 100, wSum)" },
      { key: "usdcReservePct", formula: "max(0, 100 - effJupPct - effNvdaxPct)" },
      { key: "jupUsd", formula: "capitalUsd * (effJupPct / 100)" },
      { key: "nvdaxUsd", formula: "capitalUsd * (effNvdaxPct / 100)" },
      { key: "usdcReserveUsd", formula: "capitalUsd * (usdcReservePct / 100)" },
    ],
    widgets: [
      {
        type: "kpi-grid",
        title: "Phân bổ JUP / NVDAx / USDC",
        items: [
          { label: "JUP", formula: "jupUsd", format: "usd" },
          { label: "NVDAx", formula: "nvdaxUsd", format: "usd" },
          { label: "Tiền mặt USDC", formula: "usdcReserveUsd", format: "usd" },
        ],
      },
    ],
    executionSteps: [
      {
        id: "step_buy_jup",
        protocol: "jupiter",
        action: "swap",
        title: "Mua JUP qua Jupiter",
        inputSymbol: "USDC",
        outputSymbol: "JUP",
        amountFormula: "jupUsd",
        conditionFormula: "jupUsd >= 1",
      },
      {
        id: "step_buy_nvdax",
        protocol: "jupiter",
        action: "swap",
        title: "Mua cổ phiếu NVDAx qua Jupiter",
        inputSymbol: "USDC",
        outputSymbol: "NVDAx",
        amountFormula: "nvdaxUsd",
        conditionFormula: "nvdaxUsd >= 1",
      },
      {
        id: "step_usdc_reserve",
        protocol: "reserve",
        action: "hold",
        title: "Giữ tiền mặt USDC phòng thủ",
        inputSymbol: "USDC",
        outputSymbol: "USDC",
        amountFormula: "usdcReserveUsd",
        conditionFormula: "usdcReserveUsd >= 1",
      },
    ],
  };
}

describe("Single Source of Truth: GenUiAppSpec.executionSteps", () => {
  it("evaluates 50/30/20 Spot SOL + Orca LP (-15%/+25%) + PAXG directly from AST formulas without keyword override", () => {
    const spec = parseAndNormalizeGenUiAppSpec(makeSpotLpPaxgSpec());
    expect(spec).not.toBeNull();
    expect(spec!.executionSteps).toHaveLength(4);

    // Math verifier passes 5/5 including executionSteps conservation & V3 base-weight check
    const audit = verifyGenUiSpecMath(spec!, MOCK_SOL_POOL);
    expect(audit.verified).toBe(true);
    expect(audit.issues).toEqual([]);

    const node: WhiteboardNodeItem = {
      id: "node_ssot_1",
      kind: "genui-app",
      title: "50/30/20 SOL + Orca LP + PAXG",
      poolAddress: MOCK_SOL_POOL.address,
      collapsed: false,
      expanded: true,
      params: { ...DEFAULT_NODE_PARAMS, capitalUsd: 5_000 },
      genUiApp: spec!,
      genUiValues: {},
    };

    // Even when prompt mentions "PAXG" and "backtest 90 ngày", SSOT executionSteps MUST NOT be hijacked into 70/30!
    const flow = buildExecutionFlowFromGenUi({
      genUiNode: node,
      pool: MOCK_SOL_POOL,
      prompt:
        "Tôi có $5,000 muốn chia 50% mua Spot SOL, 30% gửi LP SOL/USDC khung -15% đến +25%, và 20% mua PAXG, backtest 90 ngày",
      isVi: true,
    });

    expect(flow.steps.map((s) => s.protocol)).toEqual([
      "solana-audit",
      "jupiter",
      "jupiter",
      "orca",
      "jupiter",
    ]);

    const expectedV3Base = 1_500 * computeClmmBaseWeight(15, 25);
    expect(flow.steps[1].amountUsd).toBe(2_500);
    expect(flow.steps[1].outputSymbol).toBe("SOL");
    expect(flow.steps[2].feedsLpStepId).toBe("step_lp_orca");
    expect(flow.steps[2].amountUsd).toBeCloseTo(expectedV3Base, 0);
    expect(flow.steps[3].amountUsd).toBe(1_500);
    expect(flow.steps[3].lowerRangePct).toBe(15);
    expect(flow.steps[3].upperRangePct).toBe(25);
    expect(flow.steps[4].amountUsd).toBe(1_000);
    expect(flow.steps[4].outputSymbol).toBe("PAXG");
    expect(flow.steps[4].outputMint).toBe(PAXG_SOLANA_MINT);

    // Total pipeline USDC required equals exact $5,000 (zero LP prep double-counting!)
    const resolved = flow.steps.map((step) => ({
      step,
      live: resolveLiveStepMetrics(step, node, MOCK_SOL_POOL),
    }));
    expect(computePipelineTotalUsdcRequired(resolved)).toBe(5_000);

    // Dragging LP slider to 0% automatically hides BOTH LP prep & LP deposit steps via conditionFormula!
    const zeroLpNode: WhiteboardNodeItem = {
      ...node,
      genUiValues: { capitalUsd: 8_000, spotWeightPct: 75, lpWeightPct: 0 },
    };
    const resolvedZeroLp = flow.steps.map((step) => ({
      step,
      live: resolveLiveStepMetrics(step, zeroLpNode, MOCK_SOL_POOL),
    }));
    expect(resolvedZeroLp[1].live).toMatchObject({ amountUsd: 6_000, active: true });
    expect(resolvedZeroLp[2].live).toMatchObject({ amountUsd: 0, active: false });
    expect(resolvedZeroLp[3].live).toMatchObject({ amountUsd: 0, active: false });
    expect(resolvedZeroLp[4].live).toMatchObject({ amountUsd: 2_000, active: true });
    expect(computePipelineTotalUsdcRequired(resolvedZeroLp)).toBe(8_000);
  });

  it("evaluates an entirely different 40/40/20 JUP + NVDAx + USDC Reserve strategy cleanly", () => {
    const spec = makeJupNvdaxUsdcSpec();
    const audit = verifyGenUiSpecMath(spec, MOCK_SOL_POOL);
    expect(audit.verified).toBe(true);
    expect(audit.issues).toEqual([]);

    const evaluated = evaluateGenUiApp(spec, undefined, buildGenUiMarketContext(MOCK_SOL_POOL));
    expect(evaluated.executionSteps.map((s) => [s.outputSymbol, s.amountUsd, s.protocol, s.active])).toEqual([
      ["JUP", 1_600, "jupiter", true],
      ["NVDAx", 1_600, "jupiter", true],
      ["USDC", 800, "reserve", true],
    ]);

    const node: WhiteboardNodeItem = {
      id: "node_ssot_2",
      kind: "genui-app",
      title: "JUP + NVDAx + USDC",
      poolAddress: MOCK_SOL_POOL.address,
      collapsed: false,
      expanded: true,
      params: { ...DEFAULT_NODE_PARAMS, capitalUsd: 4_000 },
      genUiApp: spec,
      genUiValues: {},
    };
    const flow = buildExecutionFlowFromGenUi({ genUiNode: node, pool: MOCK_SOL_POOL });
    expect(flow.steps.map((s) => [s.protocol, s.outputSymbol, s.amountUsd])).toEqual([
      ["solana-audit", "JUP", 4_000],
      ["jupiter", "JUP", 1_600],
      ["jupiter", "NVDAx", 1_600],
      ["reserve", "USDC", 800],
    ]);
    expect(flow.steps[1].outputMint).toBe(KNOWN_SYMBOL_MINTS.JUP);
    expect(flow.steps[2].outputMint).toBe(NVDAX_SOLANA_MINT);
    expect(flow.steps[3].actionKind).toBe("hold");
  });

  it("catches capital conservation violations, 100%-of-LP prep swaps, and self-swaps in verifyGenUiSpecMath", () => {
    // 1. Violation: prep swap converts 100% of LP capital instead of V3 base weight
    const badLpPrep = makeSpotLpPaxgSpec();
    badLpPrep.executionSteps = badLpPrep.executionSteps!.map((s) =>
      s.id === "step_lp_prep" ? { ...s, amountFormula: "lpCapitalUsd" } : s,
    );
    const lpPrepAudit = verifyGenUiSpecMath(badLpPrep, MOCK_SOL_POOL);
    expect(lpPrepAudit.verified).toBe(false);
    expect(lpPrepAudit.issues.some((i) => /2-asset CLMM LP violation/i.test(i))).toBe(true);

    // 2. Violation: principal legs sum to 130% of capital without leverage
    const badConservation = makeJupNvdaxUsdcSpec();
    badConservation.executionSteps = [
      ...badConservation.executionSteps!,
      {
        id: "step_extra",
        protocol: "jupiter",
        action: "swap",
        title: "Extra over-allocation",
        inputSymbol: "USDC",
        outputSymbol: "SOL",
        amountFormula: "capitalUsd * 0.3",
      },
    ];
    const consAudit = verifyGenUiSpecMath(badConservation, MOCK_SOL_POOL);
    expect(consAudit.verified).toBe(false);
    expect(consAudit.issues.some((i) => /capital conservation/i.test(i))).toBe(true);

    // 3. Violation: USDC -> USDC swap instead of reserve/hold
    const badSelfSwap = makeJupNvdaxUsdcSpec();
    badSelfSwap.executionSteps = badSelfSwap.executionSteps!.map((s) =>
      s.id === "step_usdc_reserve"
        ? { ...s, protocol: "jupiter" as const, action: "swap" as const }
        : s,
    );
    const selfSwapAudit = verifyGenUiSpecMath(badSelfSwap, MOCK_SOL_POOL);
    expect(selfSwapAudit.verified).toBe(false);
    expect(selfSwapAudit.issues.some((i) => /identical token/i.test(i))).toBe(true);
  });

  it("prevents single-leg 90d backtest & LP-vs-HODL routes from hijacking bespoke multi-branch prompts", () => {
    const compositePrompt1 =
      "Tôi có $5,000 muốn chia 50% mua Spot SOL, 30% gửi LP SOL/USDC khung -15% đến +25% trong 30 ngày, và 20% mua vàng PAXG phòng thủ, dựng bảng tính, backtest 90 ngày và chuỗi thực thi Jupiter + Orca.";
    const compositePrompt2 =
      "Chia $4,000 thành 40% mua JUP, 40% mua cổ phiếu NVDAx và 20% giữ tiền mặt USDC phòng thủ, dựng bảng phân tích và chuỗi thực thi.";
    const pureSingleLpBacktest =
      "Backtest lịch sử 90 ngày thật cho LP SOL/USDC biên -15% đến +25% vốn $5,000";

    expect(isMultiBranchAllocationPrompt(compositePrompt1)).toBe(true);
    expect(isMultiBranchAllocationPrompt(compositePrompt2)).toBe(true);
    expect(isHistoricalBacktestPrompt(compositePrompt1)).toBe(false);
    expect(isUnleveragedLpVsHodlPrompt(compositePrompt1)).toBe(false);

    // Pure single-leg 90d backtest still routes cleanly!
    expect(isMultiBranchAllocationPrompt(pureSingleLpBacktest)).toBe(false);
    expect(isHistoricalBacktestPrompt(pureSingleLpBacktest)).toBe(true);
  });

  it("softens expected public-dry-run unfunded Custom 6024 (0x1788) errors when Jupiter returns a valid quote", () => {
    expect(
      isExpectedPublicDryRunQuoteVerified({
        simulationMode: "public-dry-run",
        ok: false,
        outAmountUi: 29.41,
        errSummary: "Instruction #2 failed with Custom error 6024 (0x1788)",
      }),
    ).toBe(true);

    // Must NOT soften if connected wallet actually failed, or if quote failed (outAmountUi is null/0)
    expect(
      isExpectedPublicDryRunQuoteVerified({
        simulationMode: "connected-wallet",
        ok: false,
        outAmountUi: 29.41,
        errSummary: "Instruction #2 failed with Custom error 6024 (0x1788)",
      }),
    ).toBe(false);
    expect(
      isExpectedPublicDryRunQuoteVerified({
        simulationMode: "public-dry-run",
        ok: false,
        outAmountUi: null,
        errSummary: "Instruction #2 failed with Custom error 6024 (0x1788)",
      }),
    ).toBe(false);
  });

  it("allows normalized weight-sum allocation formulas, 50/30/20 breakdown partitions, and >30 computed vars without false positives", () => {
    const spec: GenUiAppSpec = {
      version: "1.0",
      badge: "50/30/20 Partition & 33 Computed Vars",
      subtitle: "Verifies complement remainder breakdown & weight-sum normalization",
      inputs: [
        { key: "capitalUsd", label: "Tổng vốn ($)", kind: "slider", min: 500, max: 50_000, step: 500, defaultValue: 5_000, unit: "$" },
        { key: "spotPct", label: "Spot (%)", kind: "slider", min: 0, max: 100, step: 5, defaultValue: 50, unit: "%" },
        { key: "lpPct", label: "LP (%)", kind: "slider", min: 0, max: 100, step: 5, defaultValue: 30, unit: "%" },
        { key: "paxgPct", label: "PAXG (%)", kind: "slider", min: 0, max: 100, step: 5, defaultValue: 20, unit: "%" },
      ],
      computed: [
        { key: "totalW", formula: "max(spotPct + lpPct + paxgPct, 1)" },
        { key: "spotUsd", formula: "capitalUsd * spotPct / totalW" },
        { key: "lpUsd", formula: "capitalUsd * lpPct / totalW" },
        { key: "paxgUsd", formula: "max(0, capitalUsd - spotUsd - lpUsd)" },
        ...Array.from({ length: 28 }, (_, i) => ({
          key: `auxVar${i + 1}`,
          formula: `spotUsd * 0 + ${i + 1}`,
        })),
        { key: "finalMetricUsd", formula: "spotUsd + lpUsd + paxgUsd" },
      ],
      widgets: [
        {
          type: "kpi-grid",
          items: [
            { label: "Tổng phân bổ", formula: "finalMetricUsd", format: "usd" },
          ],
        },
        {
          type: "breakdown",
          title: "Cấu phần vốn ban đầu",
          items: [
            { label: "Spot SOL", formula: "spotUsd", format: "usd", color: "sky" },
            { label: "LP Orca", formula: "lpUsd", format: "usd", color: "emerald" },
            { label: "PAXG Vàng", formula: "paxgUsd", format: "usd", color: "amber" },
          ],
        },
      ],
      executionSteps: [
        {
          id: "step_spot",
          protocol: "jupiter",
          action: "swap",
          title: "Mua Spot SOL",
          inputSymbol: "USDC",
          outputSymbol: "SOL",
          amountFormula: "spotUsd",
          conditionFormula: "spotUsd >= 1",
        },
        {
          id: "step_paxg",
          protocol: "jupiter",
          action: "swap",
          title: "Mua PAXG",
          inputSymbol: "USDC",
          outputSymbol: "PAXG",
          amountFormula: "paxgUsd",
          conditionFormula: "paxgUsd >= 1",
        },
      ],
    };

    const normalized = parseAndNormalizeGenUiAppSpec(spec);
    expect(normalized).not.toBeNull();
    expect(normalized!.computed?.length).toBe(33);

    const audit = verifyGenUiSpecMath(normalized!, MOCK_SOL_POOL);
    expect(audit.verified).toBe(true);
    expect(audit.issues).toEqual([]);
  });
});
