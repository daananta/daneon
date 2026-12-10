import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { runAgentGenUi } from "@/lib/agent-genui";
import { buildExecutionFlowFromGenUi } from "@/lib/execution-flow";
import {
  buildDcaLadderFallbackSpec,
  buildGenUiMarketContext,
  buildLeverageLpCashflowFallbackSpec,
  evaluateGenUiApp,
  parseAndNormalizeGenUiAppSpec,
  type GenUiAppSpec,
} from "@/lib/genui-engine";
import { buildComposableDeFiChainSpec } from "@/lib/genui/composable-chain";
import { runDataFirstLocalFallback } from "@/lib/genui/heuristics";
import { evaluateHistoricalBacktest } from "@/lib/genui/historical-backtest";
import {
  classifyOutOfScopeOrInvalidPrompt,
  classifyPromptIntent,
  inferFollowUpNodeKind,
  isHistoricalBacktestPrompt,
  isMultiBranchAllocationPrompt,
  isMultiTokenComparePrompt,
  isQuickVerdictPrompt,
  isWalletSurgeryPrompt,
  resolveNodeCompareConfig,
} from "@/lib/genui/intent";
import { callDeepSeekCompletion } from "@/lib/genui/llm-planner";
import { buildReasoningForKind } from "@/lib/genui/materialize";
import {
  buildClmmLpVsHodlSpec,
  buildMultiBranchAllocationFallbackSpec,
  buildMultiPoolLossBudgetSpec,
  buildQuickVerdictGenUiSpec,
  buildWalletPortfolioStressSpec,
  buildWalletSurgerySpec,
  detectBespokeGenUiFallback,
} from "@/lib/genui/presets";
import { parsePromptParameters } from "@/lib/genui/prompt-parser";
import { AgentToolRunner, cachePools, executeToolCall } from "@/lib/genui/tools";
import { verifyGenUiSpecMath } from "@/lib/harness/math-verifier";
import { verifySpecSemanticFidelity } from "@/lib/harness/semantic-fidelity";
import { computeClmmBaseWeight, computeQuantMath } from "@/lib/harness/quant-calculator";
import {
  humanizeFormulaVariableName,
  sanitizeInspectPatchSummary,
} from "@/components/genui/DynamicGenUiRenderer";
import { humanizeFallbackReason } from "@/components/workbench/right/RightAiChatPane";
import {
  resolveAggregateCoingeckoModeLabel,
  shouldAutoOpenAiSidebar,
} from "@/components/workbench/DaNeonWorkbench";
import { createInitialPaperWallet, executePaperBuy } from "@/lib/paper-wallet";
import {
  buildWalletGenUiPrompt,
  buildWalletSurgeryPrompt,
  type SolanaWalletPortfolio,
} from "@/lib/solana-wallet-client";
import type { WalletSurgeryReport } from "@/lib/solana-wallet-surgery";
import type { SolanaPool } from "@/lib/types";
import { DEFAULT_NODE_PARAMS, type WhiteboardGraphState } from "@/whiteboard/types";

const SOL_POOL: SolanaPool = {
  address: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
  name: "SOL / USDC",
  baseSymbol: "SOL",
  quoteSymbol: "USDC",
  baseMint: "So11111111111111111111111111111111111111112",
  quoteMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  dexId: "orca",
  dexName: "Orca",
  priceUsd: 150,
  priceChange24h: 2.1,
  volume24hUsd: 85_000_000,
  reserveUsd: 18_500_000,
  fdvUsd: 75_000_000_000,
  buys24h: 12000,
  sells24h: 11000,
  poolCreatedAt: "2024-01-01T00:00:00Z",
  feeTierBps: 4,
  estimatedBaseApr: 45,
  healthScore: 95,
  healthLabel: "Strong",
  isSolPaired: false,
  geckoTerminalUrl: "https://www.geckoterminal.com/solana/pools/Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
  jupiterSwapUrl: "https://jup.ag/swap/USDC-SOL",
};

const BONK_POOL: SolanaPool = {
  address: "6oFWm7KPLfxnwMb3z5xwBoXNSPP3JJyirAPqPSiVcnsp",
  name: "BONK / USDC",
  baseSymbol: "BONK",
  quoteSymbol: "USDC",
  baseMint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
  quoteMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  dexId: "raydium",
  dexName: "Raydium CLMM",
  priceUsd: 0.00001885,
  priceChange24h: -3.5,
  volume24hUsd: 14_200_000,
  reserveUsd: 4_800_000,
  fdvUsd: 1_650_000_000,
  buys24h: 8500,
  sells24h: 8200,
  poolCreatedAt: "2024-02-01T00:00:00Z",
  feeTierBps: 25,
  estimatedBaseApr: 72,
  healthScore: 86,
  healthLabel: "Strong",
  isSolPaired: false,
  geckoTerminalUrl: "https://www.geckoterminal.com/solana/pools/6oFWm7KPLfxnwMb3z5xwBoXNSPP3JJyirAPqPSiVcnsp",
  jupiterSwapUrl: "https://jup.ag/swap/USDC-BONK",
};

const RAY_POOL: SolanaPool = {
  address: "6UmmUiYoBjSrhakAobJw8BvkmJtDVxaeBtbt7rxWo1mg",
  name: "RAY / USDC",
  baseSymbol: "RAY",
  quoteSymbol: "USDC",
  baseMint: "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R",
  quoteMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  dexId: "raydium",
  dexName: "Raydium CLMM",
  priceUsd: 2.45,
  priceChange24h: 1.8,
  volume24hUsd: 12_000_000,
  reserveUsd: 6_500_000,
  fdvUsd: 1_300_000_000,
  buys24h: 5000,
  sells4h: 0,
  sells24h: 4800,
  poolCreatedAt: "2024-01-01T00:00:00Z",
  feeTierBps: 25,
  estimatedBaseApr: 58,
  healthScore: 90,
  healthLabel: "Strong",
  isSolPaired: false,
  geckoTerminalUrl: "https://www.geckoterminal.com/solana/pools/6UmmUiYoBjSrhakAobJw8BvkmJtDVxaeBtbt7rxWo1mg",
  jupiterSwapUrl: "https://jup.ag/swap/USDC-RAY",
} as SolanaPool;

function makeActiveSolGraph(): WhiteboardGraphState {
  return {
    nodes: [
      {
        id: "node_pool_root",
        kind: "pool-root",
        title: "SOL/USDC Chart",
        poolAddress: SOL_POOL.address,
        collapsed: false,
        params: { ...DEFAULT_NODE_PARAMS },
      },
    ],
    edges: [],
  };
}

describe("Slice 2 Hackathon Polish Regressions", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ── Task 1: Target Token Pool Binding on Bonk Check & Fast-Paths ──────
  describe("Task 1: Target pool binding on Bonk Check & token-specific fast-paths", () => {
    it("binds Bonk Check strictly to BONK poolAddress, executionSteps, and filterQuery even when active tab is SOL/USDC", async () => {
      cachePools([SOL_POOL, BONK_POOL]);

      vi.spyOn(AgentToolRunner.prototype, "searchCoinGeckoPools").mockImplementation(
        async function (this: AgentToolRunner, args) {
          if (args.query?.toUpperCase() === "BONK") {
            this.evidence.pools = [BONK_POOL, ...this.evidence.pools];
            this.evidence.primaryPool = BONK_POOL;
            if (!this.evidence.poolsByMint) this.evidence.poolsByMint = {};
            this.evidence.poolsByMint[BONK_POOL.baseMint] = BONK_POOL;
            return {
              source: "geckoterminal-public",
              count: 1,
              topPools: [{ address: BONK_POOL.address, baseSymbol: "BONK" }],
            };
          }
          return { source: "geckoterminal-public", count: 0, topPools: [] };
        },
      );
      vi.spyOn(AgentToolRunner.prototype, "inspectTokenAndOnChainRisk").mockResolvedValue({
        symbol: "BONK",
        mint: BONK_POOL.baseMint,
      });
      vi.spyOn(AgentToolRunner.prototype, "checkJupiterExecution").mockResolvedValue({
        source: "jupiter-live",
        amountUsd: 1000,
        jupiterPriceImpactPct: 0.04,
      });
      vi.spyOn(AgentToolRunner.prototype, "analyzeOhlcvVolatility90d").mockResolvedValue({
        poolAddress: BONK_POOL.address,
        sigmaAnnualPct: 95,
      });

      const res = await runAgentGenUi({
        prompt: "Is $1,000 BONK safe to buy right now?",
        currentGraph: makeActiveSolGraph(),
        activePoolAddress: SOL_POOL.address,
        activeSpotPriceUsd: SOL_POOL.priceUsd,
        locale: "en",
      });

      const bonkNode = res.nextGraph.nodes.find((n) => n.kind === "genui-app");
      expect(bonkNode).toBeDefined();
      expect(bonkNode!.title).toBe("BONK Check");
      expect(bonkNode!.poolAddress).toBe(BONK_POOL.address);
      expect(bonkNode!.poolAddress).not.toBe(SOL_POOL.address);
      expect(res.filterQuery).toBe("BONK");
      expect(res.suggestedPreset).toBe("meme");

      const spec = bonkNode!.genUiApp!;
      expect(spec.swapTargetSymbol).toBe("BONK");
      expect(spec.swapTargetPoolAddress).toBe(BONK_POOL.address);
      expect(spec.evaluatedSpotPriceUsd).toBeCloseTo(BONK_POOL.priceUsd, 8);
      expect(spec.executionSteps).toBeDefined();
      expect(spec.executionSteps!.length).toBe(1);
      expect(spec.executionSteps![0].outputSymbol).toBe("BONK");
      expect(spec.executionSteps![0].outputMint).toBe(BONK_POOL.baseMint);
      expect(spec.executionSteps![0].poolAddress).toBe(BONK_POOL.address);

      // Even if a caller accidentally passes SOL_POOL into Stage 2 Execution Flow,
      // SSOT spec.executionSteps MUST still target Verify BONK + Swap USDC -> BONK!
      const flow = buildExecutionFlowFromGenUi({
        genUiNode: bonkNode,
        pool: SOL_POOL,
        allPools: [SOL_POOL, BONK_POOL],
        isVi: false,
      });
      expect(flow.baseSymbol).toBe("BONK");
      expect(flow.baseMint).toBe(BONK_POOL.baseMint);
      expect(flow.poolAddress).toBe(BONK_POOL.address);
      expect(flow.steps[0].titleEn).toBe("Verify BONK");
      expect(flow.steps[0].outputMint).toBe(BONK_POOL.baseMint);
      expect(flow.steps[1].titleEn).toBe("Swap USDC → BONK");
      expect(flow.steps[1].outputSymbol).toBe("BONK");
      expect(flow.steps[1].outputMint).toBe(BONK_POOL.baseMint);
      expect(flow.steps[1].amountUsd).toBe(1_000);
    });

    it("binds 90d RAY/USDC LP backtest to RAY poolAddress & filterQuery when active tab is SOL/USDC", async () => {
      cachePools([SOL_POOL, RAY_POOL]);

      vi.spyOn(AgentToolRunner.prototype, "searchCoinGeckoPools").mockImplementation(
        async function (this: AgentToolRunner, args) {
          if (args.query?.toUpperCase() === "RAY") {
            this.evidence.pools = [RAY_POOL, ...this.evidence.pools];
            this.evidence.primaryPool = RAY_POOL;
            return {
              source: "geckoterminal-public",
              count: 1,
              topPools: [{ address: RAY_POOL.address, baseSymbol: "RAY" }],
            };
          }
          return { source: "geckoterminal-public", count: 0, topPools: [] };
        },
      );
      vi.spyOn(AgentToolRunner.prototype, "analyzeOhlcvVolatility90d").mockImplementation(
        async function (this: AgentToolRunner) {
          this.evidence.ohlcvCandles = [
            { t: 1700000000, d: "Day 1", c: 2.2, h: 2.3, l: 2.1 },
            { t: 1700086400, d: "Day 2", c: 2.4, h: 2.5, l: 2.3 },
            { t: 1700172800, d: "Day 3", c: 2.45, h: 2.55, l: 2.35 },
          ];
          this.evidence.ohlcvSource = "geckoterminal-public";
          return { poolAddress: RAY_POOL.address, sigmaAnnualPct: 78 };
        },
      );

      const res = await runAgentGenUi({
        prompt: "90d RAY/USDC LP backtest ±20%",
        currentGraph: makeActiveSolGraph(),
        activePoolAddress: SOL_POOL.address,
        locale: "en",
      });

      const btNode = res.nextGraph.nodes.find((n) => n.kind === "genui-app");
      expect(btNode).toBeDefined();
      expect(btNode!.title).toBe("90d Backtest · RAY");
      expect(btNode!.poolAddress).toBe(RAY_POOL.address);
      expect(res.filterQuery).toBe("RAY");
      expect(btNode!.genUiApp?.executionSteps?.every((s) => s.poolAddress === RAY_POOL.address)).toBe(true);
    });
  });

  // ── Task 2: Asymmetric CLMM [-5%, +120%], Extreme LTV 79/80%, Leverage Fallback ──
  describe("Task 2: Asymmetric CLMM [-5%, +120%], extreme LTV 79/80% & leverage fallback math", () => {
    it("passes 5/5 math verification on valid asymmetric [-5%, +120%] LP without false ratio>=0.92 error, while still catching 100% swap bugs", () => {
      const wBase = computeClmmBaseWeight(5, 120);
      expect(wBase).toBeGreaterThan(0.92);
      expect(wBase).toBeLessThan(0.95);

      const validAsymSpec = buildClmmLpVsHodlSpec({
        pool: SOL_POOL,
        capitalUsd: 5_000,
        rangeMinPct: -5,
        rangeMaxPct: 120,
        horizonDays: 30,
        isVi: false,
      });
      const validAudit = verifyGenUiSpecMath(validAsymSpec, SOL_POOL);
      expect(validAudit.verified).toBe(true);
      expect(validAudit.issues).toEqual([]);

      // Buggy 100% base swap into a 2-asset LP MUST still fail
      const buggySpec: GenUiAppSpec = {
        ...validAsymSpec,
        executionSteps: validAsymSpec.executionSteps!.map((s) =>
          s.id === "step_prep_base" ? { ...s, amountFormula: "capitalUsd" } : s,
        ),
      };
      const buggyAudit = verifyGenUiSpecMath(buggySpec, SOL_POOL);
      expect(buggyAudit.verified).toBe(false);
      expect(buggyAudit.issues.some((i) => /2-asset CLMM LP violation/i.test(i))).toBe(true);
    });

    it("supports upperRangePct=120, ltvPct=79/80, and widened chartMax > 100 in composable-chain & multi-branch presets", () => {
      const intent79 = classifyPromptIntent(
        "Stake 100 SOL via Jito 7%, borrow USDC on Kamino at 79% LTV (8% APR), LP on Orca -5% to +120% with shock table -50% to +180%",
        undefined,
        { locale: "en", priceBySymbol: { SOL: 150 } },
      );
      const chain79 = buildComposableDeFiChainSpec({
        intentCtx: intent79,
        pool: SOL_POOL,
        isVi: false,
      });
      const ltvInput = chain79.spec.inputs.find((i) => i.key === "ltvPct");
      const upperInput = chain79.spec.inputs.find((i) => i.key === "upperRangePct");
      const chartWidget = chain79.spec.widgets.find((w) => w.type === "chart");
      expect(ltvInput?.max).toBe(80);
      expect(ltvInput?.defaultValue).toBe(79);
      expect(upperInput?.max).toBe(120);
      expect(upperInput?.defaultValue).toBe(120);
      expect(chartWidget && chartWidget.type === "chart" ? chartWidget.xMax : 0).toBeGreaterThan(100);
      expect(chain79.spec.mathAudit?.verified).toBe(true);

      // Extreme LTV 80% is also preserved (not clamped to 75%)
      const intent80 = classifyPromptIntent(
        "Stake 100 SOL via Jito 7%, borrow USDC on Kamino at 80% LTV, LP on Orca -5% to +120%",
        undefined,
        { locale: "en", priceBySymbol: { SOL: 150 } },
      );
      const chain80 = buildComposableDeFiChainSpec({
        intentCtx: intent80,
        pool: SOL_POOL,
        isVi: false,
      });
      expect(chain80.spec.inputs.find((i) => i.key === "ltvPct")?.defaultValue).toBe(80);
      expect(chain80.spec.mathAudit?.verified).toBe(true);

      // Multi-branch allocation preset also aligns upperRangePct max to 120
      const mb = buildMultiBranchAllocationFallbackSpec({
        prompt: "50% Spot + 50% Orca LP -5% to +120%",
        pool: SOL_POOL,
        rangeMinPct: -5,
        rangeMaxPct: 120,
        isVi: false,
      });
      const mbUpper = mb.spec.inputs.find((i) => i.key === "upperRangePct");
      expect(mbUpper?.max).toBe(120);
      expect(mbUpper?.defaultValue).toBe(120);
    });

    it("guards netEquityUsd >= 0 (never < -100% ROI) and computes accurate high-LTV liquidationPrice at 5x leverage", () => {
      const spec = buildLeverageLpCashflowFallbackSpec(SOL_POOL, false);
      const audit = verifyGenUiSpecMath(spec, SOL_POOL);
      expect(audit.verified).toBe(true);

      const ctx = buildGenUiMarketContext(SOL_POOL);
      // Extreme crash at 5x leverage: netEquityUsd must stay >= 0 and netRoiPct >= -100%
      const crash5x = evaluateGenUiApp(
        spec,
        { equityUsd: 5_000, leverage: 5, rangePct: 20, borrowAprPct: 10, priceMovePct: -60, holdDays: 30 },
        ctx,
      );
      expect(crash5x.computed.netEquityUsd).toBeGreaterThanOrEqual(0);
      expect(crash5x.computed.netRoiPct).toBeGreaterThanOrEqual(-100);

      // High-LTV spot (5x leverage, 0% move): debt + accrued interest > 80% of total position,
      // so HF < 1 already at spotPrice ($150) and liquidationPrice must be >= spotPrice!
      const spot5x = evaluateGenUiApp(
        spec,
        { equityUsd: 5_000, leverage: 5, rangePct: 20, borrowAprPct: 10, priceMovePct: 0, holdDays: 30 },
        ctx,
      );
      expect(spot5x.computed.healthFactor).toBeLessThan(1);
      expect(spot5x.computed.liquidationPrice).toBeGreaterThan(SOL_POOL.priceUsd);

      // In-range 4x leverage: plugging liquidationPrice back into V3 LP valuation yields HF ≈ 1.0
      const spot4x = evaluateGenUiApp(
        spec,
        { equityUsd: 5_000, leverage: 4, rangePct: 20, borrowAprPct: 10, priceMovePct: 0, holdDays: 30 },
        ctx,
      );
      const liqPrice4x = spot4x.computed.liquidationPrice;
      const shockToLiqPct = ((liqPrice4x - SOL_POOL.priceUsd) / SOL_POOL.priceUsd) * 100;
      const atLiq4x = evaluateGenUiApp(
        spec,
        { equityUsd: 5_000, leverage: 4, rangePct: 20, borrowAprPct: 10, priceMovePct: shockToLiqPct, holdDays: 30 },
        ctx,
      );
      expect(atLiq4x.computed.healthFactor).toBeCloseTo(1.0, 2);
    });
  });

  // ── Task 3: Sub-Cent Token (BONK) Precision & Quant Calculator ────────
  describe("Task 3: Sub-cent token precision in 90d backtest & quant calculator", () => {
    it("preserves 4 sig figs for sub-cent BONK prices in evaluateHistoricalBacktest (never $0.00)", () => {
      const bonkCandles = [
        { t: 1700000000, d: "Day 1", c: 0.00001885, h: 0.0000192, l: 0.0000184 },
        { t: 1700086400, d: "Day 2", c: 0.00002015, h: 0.0000205, l: 0.0000191 },
        { t: 1700172800, d: "Day 3", c: 0.00001762, h: 0.0000195, l: 0.0000172 },
      ];
      const bt = evaluateHistoricalBacktest(
        {
          type: "historical-backtest",
          title: "BONK 90d Backtest",
          strategy: "clmm-lp",
          symbol: "BONK",
          defaultRangePct: 20,
          candles: bonkCandles,
        },
        { capitalUsd: 1_000, rangePct: 20, baseAprPct: 60 },
      );
      expect(bt.points[0].price).toBeCloseTo(0.00001885, 8);
      expect(bt.points[1].price).toBeCloseTo(0.00002015, 8);
      expect(bt.lowerBoundPrice).toBeGreaterThan(0);
      expect(bt.lowerBoundPrice).toBeCloseTo(0.00001885 * 0.8, 7);
      expect(bt.upperBoundPrice).toBeGreaterThan(bt.lowerBoundPrice!);
      expect(bt.upperBoundPrice).toBeCloseTo(0.00001885 * 1.2, 7);
    });

    it("preserves sub-cent BONK precision in computeQuantMath and normalizes positive rangeMinPct", () => {
      const bonkLp = computeQuantMath({
        mode: "clmm_lp",
        capitalUsd: 1_000,
        spotPrice: 0.00001885,
        rangeMinPct: 20, // positive input must normalize to -20%, never invert Pa!
        rangeMaxPct: 20,
        baseAprPct: 50,
        horizonDays: 30,
      });
      expect(bonkLp.metrics.spotPrice).toBeCloseTo(0.00001885, 8);
      expect(bonkLp.metrics.lowerPrice).toBeCloseTo(0.00001885 * 0.8, 7);
      expect(bonkLp.metrics.upperPrice).toBeCloseTo(0.00001885 * 1.2, 7);
      expect(bonkLp.metrics.lowerPrice).toBeLessThan(bonkLp.metrics.spotPrice);
      expect(bonkLp.summary).not.toContain("[0..0]");
      expect(bonkLp.summary).toContain("0.00001508");

      // spot_lp_split positive rangeMinPct produces identical result to negative rangeMinPct
      const splitPos = computeQuantMath({
        mode: "spot_lp_split",
        capitalUsd: 5_000,
        spotPrice: 150,
        spotWeightPct: 50,
        rangeMinPct: 20,
        rangeMaxPct: 20,
      });
      const splitNeg = computeQuantMath({
        mode: "spot_lp_split",
        capitalUsd: 5_000,
        spotPrice: 150,
        spotWeightPct: 50,
        rangeMinPct: -20,
        rangeMaxPct: 20,
      });
      expect(splitPos.metrics.combinedSlPnlUsd).toBeCloseTo(
        splitNeg.metrics.combinedSlPnlUsd,
        2,
      );
    });
  });

  // ── Task 4: 100% Allocation Regex & Judge Prompt Misroutes ────────────
  describe("Task 4: 100% allocation regex & EN/VI judge prompt routing", () => {
    it("parses '100% Spot SOL' as 100% (never 0%) in prompt-parser & presets", () => {
      const parsed = parsePromptParameters("Allocate 100% Spot SOL with $5,000");
      expect(parsed.allocationLegs).toEqual([
        { kind: "spot", symbol: "SOL", weightPct: 100 },
      ]);

      const mb = buildMultiBranchAllocationFallbackSpec({
        prompt: "100% Spot SOL",
        pool: SOL_POOL,
        capitalUsd: 5_000,
        isVi: false,
      });
      expect(mb.spec.inputs.find((i) => i.key === "spotPct")?.defaultValue).toBe(100);
      expect(mb.spec.inputs.find((i) => i.key === "lpPct")?.defaultValue).toBe(0);
    });

    it("routes 'Compare SOL vs JUP vs BONK' to multi-compare with all mentioned symbols (never Tight vs Wide LP)", async () => {
      cachePools([SOL_POOL]);
      expect(isMultiTokenComparePrompt("Compare SOL vs JUP vs BONK")).toBe(true);
      expect(inferFollowUpNodeKind("compare sol vs jup vs bonk")).toBe("multi-compare");

      const runner = new AgentToolRunner(undefined, "test_cmp", "en");
      runner.evidence.primaryPool = SOL_POOL;
      runner.evidence.pools = [SOL_POOL];
      vi.spyOn(runner, "analyzeOhlcvVolatility90d").mockResolvedValue({
        poolAddress: SOL_POOL.address,
        sigmaAnnualPct: 75,
      });

      const res = await runDataFirstLocalFallback({
        prompt: "Compare SOL vs JUP vs BONK",
        currentGraph: makeActiveSolGraph(),
        activePoolAddress: SOL_POOL.address,
        runner,
        overrides: {},
        isVi: false,
      });
      expect(res.action).not.toBe("branch");
      const compareNode = res.nextGraph.nodes.find((n) => n.kind === "multi-compare");
      expect(compareNode).toBeDefined();
      expect(compareNode!.compareConfig?.symbols).toEqual(["SOL", "JUP", "BONK"]);
      expect(compareNode!.title).toBe("Compare SOL · JUP · BONK");
    });

    it("preserves shockPct=-50 on 'What if SOL drops 50%?' without hijacking into Tight vs Wide LP", async () => {
      cachePools([SOL_POOL]);
      const intent = classifyPromptIntent("What if SOL drops 50%?", makeActiveSolGraph(), {
        locale: "en",
      });
      expect(intent.overrides.shockPct).toBe(-50);

      const runner = new AgentToolRunner(undefined, "test_shock", "en");
      runner.evidence.primaryPool = SOL_POOL;
      runner.evidence.pools = [SOL_POOL];
      vi.spyOn(runner, "analyzeOhlcvVolatility90d").mockResolvedValue({
        poolAddress: SOL_POOL.address,
        sigmaAnnualPct: 75,
      });

      const res = await runDataFirstLocalFallback({
        prompt: "What if SOL drops 50%?",
        currentGraph: makeActiveSolGraph(),
        activePoolAddress: SOL_POOL.address,
        runner,
        overrides: intent.overrides,
        intentCtx: intent,
        isVi: false,
      });
      expect(res.action).toBe("tail_chain");
      const stressNode = res.nextGraph.nodes.find((n) => n.kind === "stress-hedge");
      expect(stressNode).toBeDefined();
      expect(stressNode!.params.shockPct).toBe(-50);
    });

    it("parses 'Build a 50/50 SOL + PAXG portfolio' into multi-branch-allocation with 50/50 weights", () => {
      const prompt = "Build a 50/50 SOL + PAXG portfolio";
      const intent = classifyPromptIntent(prompt, undefined, { locale: "en" });
      expect(intent.params.allocationLegs).toEqual([
        { kind: "spot", symbol: "SOL", weightPct: 50 },
        { kind: "hedge", symbol: "PAXG", weightPct: 50 },
      ]);
      expect(isMultiBranchAllocationPrompt(prompt, intent.params)).toBe(true);
      expect(intent.primaryIntent).toBe("multi-branch-allocation");

      const mb = buildMultiBranchAllocationFallbackSpec({
        prompt,
        pool: SOL_POOL,
        capitalUsd: 10_000,
        isVi: false,
      });
      expect(mb.spec.inputs.find((i) => i.key === "spotPct")?.defaultValue).toBe(50);
      expect(mb.spec.inputs.find((i) => i.key === "lpPct")?.defaultValue).toBe(0);
    });

    it("routes 'Audit my wallet', 'Is WIF safe?', 'Check WIF safety', '90d RAY/USDC LP backtest ±20%', and allows 'check bonk_solana_pool'", () => {
      expect(isWalletSurgeryPrompt("Audit my wallet")).toBe(true);
      expect(isQuickVerdictPrompt("Is WIF safe?")).toBe(true);
      expect(isQuickVerdictPrompt("Check WIF safety")).toBe(true);
      expect(isHistoricalBacktestPrompt("90d RAY/USDC LP backtest ±20%")).toBe(true);
      expect(parsePromptParameters("90d RAY/USDC LP backtest ±20%").requestedOutputs.historicalBacktest).toBe(true);

      expect(classifyOutOfScopeOrInvalidPrompt("check bonk_solana_pool")).toBeNull();
      expect(classifyOutOfScopeOrInvalidPrompt("NOT_A_VALID_MINT_12345!!!")).toBe(
        "invalid-address",
      );
    });
  });

  // ── Task 5: EN/VI Leaks, Copy De-Slop, Tool Guards, LLM 429 & Paper Micro-Buys ──
  describe("Task 5: EN/VI leaks, copy de-slop, tools validation, LLM 429 retry & paper micro-buys", () => {
    it("eliminates Vietnamese leaks in EN mode and strips slop phrases across builders", () => {
      const enCompare = resolveNodeCompareConfig(
        { kind: "multi-compare", title: "" },
        "Compare SOL vs JUP vs BONK",
        false,
      );
      expect(enCompare?.title).toBe("Compare SOL · JUP · BONK");

      const enStress = buildWalletPortfolioStressSpec(SOL_POOL, 10_000, false);
      expect(JSON.stringify(enStress)).not.toContain("PnL (VND)");
      expect(JSON.stringify(enStress)).toContain("PnL (%)");

      const enDca = buildDcaLadderFallbackSpec(SOL_POOL, false);
      expect(JSON.stringify(enDca)).not.toContain("PnL (VND)");

      const viDca = buildDcaLadderFallbackSpec(SOL_POOL, true);
      expect(JSON.stringify(viDca)).toContain("PnL (VND)");

      const fallbackParsed = parseAndNormalizeGenUiAppSpec({
        inputs: [{ key: "x", label: "X", kind: "slider", min: 1, max: 10, defaultValue: 5 }],
        widgets: [{ type: "kpi-grid", items: [{ label: "V", formula: "x", format: "number" }] }],
      });
      expect(fallbackParsed?.badge).toBe("Strategy Model");
      expect(fallbackParsed?.badge).not.toContain("Dynamic Micro-App");

      const walletPortfolio: SolanaWalletPortfolio = {
        address: "86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY",
        solBalance: 10,
        solPriceUsd: 150,
        totalValueUsd: 1500,
        tokenCount: 1,
        token2022Count: 0,
        holdings: [],
        rpcSource: "mainnet",
        fetchedAt: "2026-12-09T00:00:00Z",
      };
      expect(buildWalletGenUiPrompt(walletPortfolio, "en")).not.toContain("AI Micro-App");
      expect(buildWalletGenUiPrompt(walletPortfolio, "vi")).not.toContain("AI Micro-App");
      expect(buildWalletSurgeryPrompt(walletPortfolio.address, "toly.sol", "vi")).not.toContain("ví thật");
      expect(buildWalletSurgeryPrompt(walletPortfolio.address, "toly.sol", "en")).not.toContain("Wallet Surgery");

      const report: WalletSurgeryReport = {
        address: walletPortfolio.address,
        label: "toly.sol",
        source: "mainnet-rpc",
        rpcSource: "mainnet",
        totalValueUsd: 5000,
        riskyBeforeUsd: 4000,
        goldBeforeUsd: 500,
        stableBeforeUsd: 500,
        riskySharePct: 80,
        tokenCount: 3,
        token2022Count: 0,
        redFlagCount: 0,
        topRiskSymbol: "SOL",
        topRiskSharePct: 80,
        maxExitSlippagePct: 0.1,
        auditedHoldings: [],
        fetchedAt: "2026-12-09T00:00:00Z",
        solCandles90d: [],
        goldCandles90d: [],
      };
      const enRebal = buildWalletSurgerySpec({ report, isVi: false });
      const viRebal = buildWalletSurgerySpec({ report, isVi: true });
      expect(enRebal.badge).toBe("Wallet Rebalance · toly.sol");
      expect(viRebal.badge).toBe("Tái cân bằng Ví · toly.sol");

      const dcaFallback = detectBespokeGenUiFallback("Build a DCA ladder for SOL", SOL_POOL);
      expect(dcaFallback?.title).toBe("SOL DCA & Exit Ladder");
      expect(dcaFallback?.title).not.toContain("App");

      const reasoning = buildReasoningForKind(
        "safety-xray",
        { pools: [SOL_POOL], primaryPool: SOL_POOL, risk: null, jupiter: null, volatility: null },
        DEFAULT_NODE_PARAMS,
      );
      expect(reasoning).not.toContain("Auto-spawned:");

      // execution-flow titleEn has no Vietnamese "Quy trình" when title & badge are omitted
      const flowNoTitle = buildExecutionFlowFromGenUi({
        genUiNode: {
          id: "n1",
          kind: "genui-app",
          title: "",
          poolAddress: SOL_POOL.address,
          collapsed: false,
          params: DEFAULT_NODE_PARAMS,
          genUiApp: {
            ...buildQuickVerdictGenUiSpec({ pool: SOL_POOL, capitalUsd: 500, isVi: false }),
            badge: "",
          },
        },
        pool: SOL_POOL,
        isVi: false,
      });
      expect(flowNoTitle.titleEn).toBe("SOL Execution Flow");
      expect(flowNoTitle.titleEn).not.toContain("Quy trình");
    });

    it("rejects invalid LLM-supplied pubkeys before RPC calls and avoids CoinGecko Pro label without API key", async () => {
      const prevCgKey = process.env.COINGECKO_API_KEY;
      delete process.env.COINGECKO_API_KEY;
      try {
        const runner = new AgentToolRunner(undefined, "test_pubkeys", "en");
        const badMintRes = await executeToolCall(runner, {
          id: "tc_1",
          type: "function",
          function: {
            name: "inspect_token_and_onchain_risk",
            arguments: JSON.stringify({ mint: "not-a-valid-pubkey", poolAddress: "bad" }),
          },
        });
        expect(badMintRes.error).toMatch(/Invalid Solana mint/i);

        const badWalletRes = await executeToolCall(runner, {
          id: "tc_2",
          type: "function",
          function: {
            name: "audit_wallet_surgery",
            arguments: JSON.stringify({ address: "0x1234567890abcdef1234567890abcdef12345678" }),
          },
        });
        expect(badWalletRes.error).toMatch(/Invalid Solana wallet address/i);

        // Without COINGECKO_API_KEY, step labels must NOT claim "CoinGecko Pro"
        vi.spyOn(globalThis, "fetch").mockResolvedValue(
          new Response(JSON.stringify({ data: [], included: [] }), { status: 200 }),
        );
        await runner.searchCoinGeckoPools({ query: "SOL" });
        expect(runner.trace[0].label).not.toContain("CoinGecko Pro");
        expect(runner.trace[0].label).toContain("CoinGecko");
      } finally {
        if (prevCgKey !== undefined) process.env.COINGECKO_API_KEY = prevCgKey;
      }
    });

    it("omits 'click Retry' when fallback reason is no_api_key", async () => {
      cachePools([SOL_POOL]);
      const runner = new AgentToolRunner(undefined, "test_nokey", "en");
      runner.evidence.primaryPool = SOL_POOL;
      runner.evidence.pools = [SOL_POOL];
      vi.spyOn(runner, "analyzeOhlcvVolatility90d").mockResolvedValue({
        poolAddress: SOL_POOL.address,
        sigmaAnnualPct: 70,
      });

      const res = await runDataFirstLocalFallback({
        prompt: "Build a DCA ladder for $2,000 SOL",
        currentGraph: makeActiveSolGraph(),
        activePoolAddress: SOL_POOL.address,
        runner,
        overrides: { capitalUsd: 2_000 },
        fallbackNotice: {
          isFallback: true,
          tier: "preset-fallback",
          reason: "no_api_key",
        },
        isVi: false,
      });
      expect(res.reply).not.toMatch(/click retry/i);
    });

    it("retries once on HTTP 429 with backoff in callDeepSeekCompletion", async () => {
      let calls = 0;
      vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
        calls += 1;
        if (calls === 1) {
          return new Response("rate limited", {
            status: 429,
            headers: { "retry-after": "0" },
          });
        }
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: "stop",
                message: { content: "{\"ok\":true}", tool_calls: [] },
              },
            ],
            usage: { prompt_tokens: 100, completion_tokens: 20 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      });

      const res = await callDeepSeekCompletion({
        baseUrl: "https://api.deepseek.com/v1",
        apiKey: "sk-test",
        model: "deepseek-chat",
        isThinkingDisabled: true,
        messages: [{ role: "user", content: "hi" }],
        includeTools: false,
      });
      expect(calls).toBe(2);
      expect(res.content).toBe("{\"ok\":true}");
      expect(res.errorKind).toBeUndefined();
    });

    it("preserves sub-cent costBasisUsd & avgEntryPriceUsd on micro-buys in paper-wallet", () => {
      const initial = createInitialPaperWallet();
      const buyRes = executePaperBuy(initial, {
        mint: BONK_POOL.baseMint,
        symbol: "BONK",
        poolAddress: BONK_POOL.address,
        decimals: 5,
        usdcSpent: 0.00004,
        tokenReceived: 2.122,
      });
      expect(buyRes.ok).toBe(true);
      const pos = buyRes.state.positions[BONK_POOL.baseMint];
      expect(pos).toBeDefined();
      expect(pos.costBasisUsd).toBeGreaterThan(0);
      expect(pos.costBasisUsd).toBeCloseTo(0.00004, 8);
      expect(pos.avgEntryPriceUsd).toBeGreaterThan(0);
      expect(pos.avgEntryPriceUsd).toBeCloseTo(0.00004 / 2.122, 8);
    });
  });

  describe("Track A — Wave 1 & Wave 4 UI/UX Polish Regressions", () => {
    it("P0-1: defaults cold start to EN, opens Assistant on desktop >=1024px, and prevents parallel pool preset fallback overwrite", () => {
      const i18nSource = fs.readFileSync(
        path.resolve(process.cwd(), "src/lib/i18n.tsx"),
        "utf8",
      );
      const layoutSource = fs.readFileSync(
        path.resolve(process.cwd(), "src/app/layout.tsx"),
        "utf8",
      );
      expect(i18nSource).toContain('useState<Locale>("en")');
      expect(layoutSource).toContain('<html lang="en"');

      expect(shouldAutoOpenAiSidebar(1280, null)).toBe(true);
      expect(shouldAutoOpenAiSidebar(1024, null)).toBe(true);
      expect(shouldAutoOpenAiSidebar(1280, "open")).toBe(true);
      expect(shouldAutoOpenAiSidebar(1280, "closed")).toBe(false);
      expect(shouldAutoOpenAiSidebar(768, null)).toBe(false);

      const presetStates = new Map<
        "top-solana" | "rwa" | "meme",
        { isFallback: boolean; label: "CoinGecko Pro" | "CoinGecko API" | "Offline snapshot" }
      >([
        ["rwa", { isFallback: true, label: "Offline snapshot" }],
        ["top-solana", { isFallback: false, label: "CoinGecko Pro" }],
        ["meme", { isFallback: false, label: "CoinGecko API" }],
      ]);
      // Sibling live success MUST NOT overwrite "Offline snapshot" while any preset fell back
      expect(resolveAggregateCoingeckoModeLabel(presetStates)).toBe("Offline snapshot");

      // Once all presets recover live, aggregate restores to CoinGecko Pro
      presetStates.set("rwa", { isFallback: false, label: "CoinGecko Pro" });
      expect(resolveAggregateCoingeckoModeLabel(presetStates)).toBe("CoinGecko Pro");
    });

    it("P0-2: Starter #3 (toly.sol) Wallet Surgery achieves 5/5 exact semantic fidelity in both VI and EN", () => {
      const tolyReport: WalletSurgeryReport = {
        address: "toly111111111111111111111111111111111111111",
        label: "toly.sol",
        source: "mainnet-rpc",
        rpcSource: "mainnet",
        totalValueUsd: 120_000,
        riskyBeforeUsd: 100_000,
        goldBeforeUsd: 0,
        stableBeforeUsd: 20_000,
        riskySharePct: 83.3,
        topRiskSymbol: "SOL",
        topRiskSharePct: 75,
        tokenCount: 5,
        redFlagCount: 1,
        token2022Count: 1,
        maxExitSlippagePct: 0.45,
        auditedHoldings: [
          {
            symbol: "SOL",
            name: "Solana",
            mint: SOL_POOL.baseMint,
            amount: 600,
            valueUsd: 90_000,
            weightPct: 75,
            bucket: "risky",
            tokenProgram: "native-sol",
            hasPermanentDelegate: false,
            mintAuthorityActive: false,
            freezeAuthorityActive: false,
            transferFeeBps: 0,
            exitSlippagePct: 0.15,
            riskLevel: "ok",
            flagsVi: [],
            flagsEn: [],
          },
          {
            symbol: "USDC",
            name: "USD Coin",
            mint: SOL_POOL.quoteMint,
            amount: 20_000,
            valueUsd: 20_000,
            weightPct: 16.7,
            bucket: "stable",
            tokenProgram: "spl-token",
            hasPermanentDelegate: false,
            mintAuthorityActive: false,
            freezeAuthorityActive: false,
            transferFeeBps: 0,
            exitSlippagePct: 0,
            riskLevel: "ok",
            flagsVi: [],
            flagsEn: [],
          },
        ],
        ohlcvSource: "coingecko-pro",
        solCandles90d: [
          { t: 1, d: "D1", c: 140 },
          { t: 2, d: "D2", c: 145 },
          { t: 3, d: "D3", c: 150 },
        ],
        goldCandles90d: [
          { t: 1, c: 2_600 },
          { t: 2, c: 2_620 },
          { t: 3, c: 2_650 },
        ],
        fetchedAt: new Date().toISOString(),
      };

      const starterPrompts = [
        {
          isVi: true,
          prompt:
            "Kiểm toán & tái cân bằng ví toly.sol: kiểm tra Token-2022, trượt giá thoát lệnh Jupiter và mô phỏng tái cân bằng Trước → Sau với PAXG + USDC",
        },
        {
          isVi: false,
          prompt:
            "Audit and rebalance toly.sol: check Token-2022 flags, Jupiter exit slippage, and simulate Before → After rebalance with PAXG + USDC",
        },
      ];

      for (const { isVi, prompt } of starterPrompts) {
        const intentCtx = classifyPromptIntent(prompt, undefined, {
          priceBySymbol: { SOL: 150 },
        });
        const spec = buildWalletSurgerySpec({
          report: tolyReport,
          pool: SOL_POOL,
          isVi,
        });
        expect(spec.mathAudit?.verified).toBe(true);
        expect(spec.executionSteps?.some((s) => s.protocol === "jupiter")).toBe(true);

        const fidelity = verifySpecSemanticFidelity(intentCtx, spec, SOL_POOL);
        expect(fidelity.status, fidelity.issues.join("; ")).toBe("exact");
        expect(fidelity.checksPassed).toBe(5);
        expect(fidelity.checksTotal).toBe(5);
        expect(fidelity.missingProtocols).toEqual([]);
      }
    });

    it("P0-7, P1-5, P1-9, P1-10, P1-11: anti-AI-slop, concise loss-budget KPI, toast obsidian, graph pills & Safety X-Ray", () => {
      // Inspect-to-Edit pill strips AI AST developer jargon cleanly
      expect(sanitizeInspectPatchSummary("Updated via AI AST", false)).toBe("Updated");
      expect(sanitizeInspectPatchSummary("Đã cập nhật bằng AI AST", true)).toBe("Đã cập nhật");

      // Formula Inspector humanizes raw camelCase keys
      expect(humanizeFormulaVariableName("balCrashLossUsd", undefined, "en")).toBe(
        "Balanced Crash Loss ($)",
      );
      expect(humanizeFormulaVariableName("effLpAllocPct", undefined, "en")).toBe(
        "Effective LP Alloc (%)",
      );

      // Softened fallback copy never leaks "mô hình dự phòng" or "fallback model"
      for (const reason of [
        "math_audit_failed",
        "semantic_mismatch",
        "llm_unavailable",
        "truncated",
      ]) {
        const en = humanizeFallbackReason(reason, "en") ?? "";
        const vi = humanizeFallbackReason(reason, "vi") ?? "";
        expect(en.toLowerCase()).not.toContain("fallback model");
        expect(vi.toLowerCase()).not.toContain("mô hình dự phòng");
      }

      // Loss-budget KPI #2 uses concise unclipped label in VI & EN
      const scanStub = {
        scannedCount: 8,
        filteredOutCount: 2,
        jupiterSlippagePct: 0.08,
        ohlcvSource: "coingecko-pro" as const,
        solCandles90d: [
          { t: 1, d: "D1", c: 145 },
          { t: 2, d: "D2", c: 148 },
          { t: 3, d: "D3", c: 150 },
        ],
        goldCandles90d: [
          { t: 1, c: 2_600 },
          { t: 2, c: 2_610 },
          { t: 3, c: 2_620 },
        ],
        primaryCrypto: {
          pool: SOL_POOL,
          category: "crypto-major" as const,
          sigmaAnnualPct: 68,
          maxDrawdown90dPct: -32,
          smoothAprWidePct: 24,
          smoothAprMidPct: 42,
          smoothAprTightPct: 68,
        },
        secondaryCrypto: null,
        goldRwa: null,
        equityRwa: null,
      };
      const enLoss = buildMultiPoolLossBudgetSpec({ scan: scanStub, isVi: false });
      const viLoss = buildMultiPoolLossBudgetSpec({ scan: scanStub, isVi: true });
      const enKpiGrid = enLoss.widgets.find((w) => w.type === "kpi-grid");
      const viKpiGrid = viLoss.widgets.find((w) => w.type === "kpi-grid");
      expect(enKpiGrid?.type === "kpi-grid" && enKpiGrid.items[1].label).toBe(
        "Crash -30% (ex-fees)",
      );
      expect(viKpiGrid?.type === "kpi-grid" && viKpiGrid.items[1].label).toBe(
        "Lỗ sập -30% (chưa phí)",
      );

      // Verify Toaster top-center + offset 44 & ComparePanel honest fallback provenance
      const providersSrc = fs.readFileSync(
        path.resolve(process.cwd(), "src/components/Providers.tsx"),
        "utf8",
      );
      expect(providersSrc).toContain('position="top-center"');
      expect(providersSrc).toContain("offset={{ top: 44 }}");
      expect(providersSrc).not.toContain("richColors");

      const compareSrc = fs.readFileSync(
        path.resolve(process.cwd(), "src/panels/compare/ComparePanel.tsx"),
        "utf8",
      );
      expect(compareSrc).toContain("isStale={isFallbackSource}");
      expect(compareSrc).toContain("Offline Snapshot");

      // Verify 2D SVG edge pills use opaque contrasting fill #1c1f26 & stroke #3b404c
      const graphSrc = fs.readFileSync(
        path.resolve(process.cwd(), "src/components/execution/StrategyFlowGraph.tsx"),
        "utf8",
      );
      expect(graphSrc).toContain('fill="#1c1f26"');
      expect(graphSrc).toContain('"#3b404c"');

      // Verify Safety X-Ray renders real On-Chain Security X-Ray checks (Mint/Freeze, T22, Top-10, Jupiter)
      const quantSrc = fs.readFileSync(
        path.resolve(process.cwd(), "src/panels/quant/QuantPanel.tsx"),
        "utf8",
      );
      expect(quantSrc).toContain("safety-xray-onchain-audit");
      expect(quantSrc).toContain("Mint Authority");
      expect(quantSrc).toContain("Freeze Authority");
      expect(quantSrc).toContain("Token-2022 Extensions");
      expect(quantSrc).toContain("Top-10 Holders");
      expect(quantSrc).toContain("/api/solana-intel");
      expect(quantSrc).toContain("/api/jupiter-quote");
    });
  });
});
