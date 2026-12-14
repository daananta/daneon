import { describe, expect, it } from "vitest";
import {
  buildContextualDrillDowns,
  buildExecutionFlowFromGenUi,
} from "@/lib/execution-flow";
import { compileStrategyIR, validateStrategyIR } from "@/lib/strategy-ir";
import { SOL_MINT, USDC_MINT } from "@/lib/solana-onchain";
import {
  computePaperPortfolioStats,
  createInitialPaperWallet,
  executePaperBuy,
  topUpPaperUsdcTo,
} from "@/lib/paper-wallet";
import {
  buildInitialStrategyRun,
  computeStrategyRunLiveStatus,
  deriveStrategyRunStatus,
} from "@/lib/strategy-runs";
import type { SolanaPool } from "@/lib/types";
import { DEFAULT_NODE_PARAMS, type WhiteboardNodeItem } from "@/whiteboard/types";

const MOCK_SOL_POOL: SolanaPool = {
  address: "sol-usdc-orca-pool",
  observation: { source: "coingecko-pro", observedAt: Date.now() },
  clmmObservation: { source: "solana-rpc", venue: "orca", slot: 100, observedAt: Date.now(),
    address: "sol-usdc-orca-pool", baseMint: SOL_MINT, quoteMint: USDC_MINT },
  name: "SOL / USDC",
  baseSymbol: "SOL",
  quoteSymbol: "USDC",
  baseMint: SOL_MINT,
  quoteMint: USDC_MINT,
  dexId: "orca-whirlpool",
  dexName: "Orca Whirlpool",
  priceUsd: 60.6,
  priceChange24h: 2.5,
  volume24hUsd: 45_000_000,
  reserveUsd: 18_000_000,
  fdvUsd: 35_000_000_000,
  buys24h: 12_000,
  sells24h: 11_000,
  poolCreatedAt: "2023-01-01T00:00:00Z",
  estimatedBaseApr: 45,
  feeTierBps: 25,
  healthScore: 95,
  healthLabel: "Strong",
  isSolPaired: false,
  geckoTerminalUrl: "https://www.geckoterminal.com/solana/pools/sol-usdc-orca-pool",
  jupiterSwapUrl: "https://jup.ag/swap/USDC-SOL",
};

describe("Strategy Workflow Pipeline & Honest Demo Accounting", () => {
  it("keeps Demo PnL strictly $0.00 when topping up sandbox balance to test larger strategies", () => {
    const fresh = createInitialPaperWallet();
    const topped = topUpPaperUsdcTo(fresh, 10_000);
    expect(topped.usdcBalance).toBe(10_000);
    expect(topped.depositedUsdc).toBe(10_000);

    const statsBefore = computePaperPortfolioStats(topped, {});
    expect(statsBefore.totalEquityUsd).toBe(10_000);
    expect(statsBefore.totalPnlUsd).toBe(0);
    expect(statsBefore.totalPnlPct).toBe(0);

    const buy = executePaperBuy(topped, {
      mint: MOCK_SOL_POOL.baseMint,
      symbol: "SOL",
      usdcSpent: 3_000,
      tokenReceived: 50, // $60 entry
    });
    expect(buy.ok).toBe(true);
    if (!buy.ok) return;

    // SOL rises from $60 to $66 (+$300 on 50 SOL -> +3.00% on $10,000 deposited)
    const statsAfter = computePaperPortfolioStats(buy.state, {
      [MOCK_SOL_POOL.baseMint]: 66,
    });
    expect(statsAfter.totalEquityUsd).toBe(10_300);
    expect(statsAfter.totalPnlUsd).toBe(300);
    expect(statsAfter.totalPnlPct).toBe(3);
  });

  it("uses exact computed base-inventory USD for CLMM LP Jupiter prep leg when present in spec", () => {
    const ir = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 7_500, denomination: "usd", symbol: "USDC" },
      horizonDays: 90,
      shockRange: { minPct: -40, maxPct: 40 },
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [{ id: "lp_sol", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC",
        lowerPct: 30, upperPct: 30, funding: { source: "wallet", weightPct: 100 } }],
    }).ir!;
    const lpSpec = compileStrategyIR(ir, {
      pools: [MOCK_SOL_POOL], primaryPool: MOCK_SOL_POOL, risk: null, jupiter: null, volatility: null,
    }).spec;
    const node: WhiteboardNodeItem = {
      id: "node_lp_exact",
      kind: "genui-app",
      title: "LP SOL/USDC vs HODL — IL Lab",
      poolAddress: MOCK_SOL_POOL.address,
      collapsed: false,
      expanded: true,
      params: { ...DEFAULT_NODE_PARAMS, capitalUsd: 7_500, horizonDays: 90 },
      genUiApp: lpSpec,
      genUiValues: { capitalUsd: 7_500, rangePct: 30, horizonDays: 90 },
    };

    const flow = buildExecutionFlowFromGenUi({
      genUiNode: node,
      pool: MOCK_SOL_POOL,
      isVi: true,
    });

    expect(flow.steps.map((s) => s.protocol)).toEqual([
      "solana-audit",
      "jupiter",
      "orca",
    ]);
    // Step 2 matches exact lp_sol_prepUsd (~$3,220.83, ~43%) instead of hardcoded 50% ($3,750)!
    expect(flow.steps[1].amountFormula).toBe("lp_sol_prepUsd");
    expect(flow.steps[1].amountUsd).toBeCloseTo(3_220.83, 1);
    expect(flow.steps[1].feedsLpStepId).toBe(flow.steps[2].id);
    expect(flow.steps[1].titleVi).toContain("Jupiter");
    expect(flow.steps[2].amountUsd).toBe(7_500);
    expect(flow.steps[2].rangePct).toBe(30);

    // Contextual drill-down actions carry tuned $7,500, ±30%, 90 ngày parameters
    const drillDowns = buildContextualDrillDowns({
      spec: lpSpec,
      values: node.genUiValues,
      pool: MOCK_SOL_POOL,
      flowConfig: flow,
      isVi: true,
    });
    expect(drillDowns.length).toBe(3);
    expect(drillDowns[0].prompt).toContain("$7,500");
    expect(drillDowns[0].prompt).toContain("±30%");
    expect(drillDowns[0].prompt).toContain("90 ngày");
  });

  it("tracks multi-step strategy runs, safety-gate halts, and live CLMM In-Range / Out-of-Range state", () => {
    const flow = buildExecutionFlowFromGenUi({
      genUiNode: null,
      pool: MOCK_SOL_POOL,
      prompt: "Rải CLMM LP SOL/USDC $5,000 biên ±20%",
      isVi: true,
    });

    const run = buildInitialStrategyRun({
      id: "wf_test_1",
      config: flow,
      resolvedAmounts: {
        [flow.steps[0].id]: { amountUsd: 5_000 },
        [flow.steps[1].id]: { amountUsd: 2_500 },
        [flow.steps[2].id]: { amountUsd: 5_000, rangePct: 20 },
      },
      executionMode: "batch",
      tradingMode: "demo",
      entryPriceUsd: 60,
    });

    expect(run.lowerPriceUsd).toBeCloseTo(48, 2);
    expect(run.upperPriceUsd).toBeCloseTo(72, 2);
    expect(run.status).toBe("in_progress");

    // Blocked at Step 1 -> halted_risk
    const blockedSteps = run.steps.map((s, idx) =>
      idx === 0 ? { ...s, state: "blocked" as const } : s
    );
    expect(deriveStrategyRunStatus(blockedSteps)).toBe("halted_risk");

    // All steps executed -> completed
    const completedRun = {
      ...run,
      steps: run.steps.map((s) => ({ ...s, state: "executed" as const })),
      status: "completed" as const,
    };
    expect(deriveStrategyRunStatus(completedRun.steps)).toBe("completed");

    // Live range telemetry: in-range at $65, below-range at $45, above-range at $75
    const inRange = computeStrategyRunLiveStatus(completedRun, 65);
    expect(inRange.completedSteps).toBe(3);
    expect(inRange.progressPct).toBe(100);
    expect(inRange.rangeState).toBe("in_range");
    expect(inRange.priceChangePct).toBeCloseTo(8.33, 2);

    expect(computeStrategyRunLiveStatus(completedRun, 45).rangeState).toBe("below_range");
    expect(computeStrategyRunLiveStatus(completedRun, 75).rangeState).toBe("above_range");
    for (const missing of [null, undefined, NaN, 0, -1, Infinity]) {
      expect(computeStrategyRunLiveStatus(completedRun, missing)).toMatchObject({
        rangeState: "unknown", priceChangePct: null, livePriceUsd: null, progressPct: 100,
      });
    }
  });
});
