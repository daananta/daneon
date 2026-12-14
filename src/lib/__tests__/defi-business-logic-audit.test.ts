import { walletLedger } from "../wallet-ledger";
import { PAXG_POOL as priceOfGold } from "./helpers/pbt-strategy-ir-arbs";
import { describe, expect, it } from "vitest";
import {
  buildExecutionFlowFromGenUi,
  computePipelineTotalUsdcRequired,
  JITOSOL_SOLANA_MINT,
  NVDAX_SOLANA_MINT,
  PAXG_SOLANA_MINT,
  resolveLiveStepMetrics,
} from "@/lib/execution-flow";
import { formatUsdCompact } from "@/lib/format";
import {
  buildGenUiMarketContext,
  buildLeverageLpCashflowFallbackSpec,
  evaluateGenUiApp,
} from "@/lib/genui-engine";
import { evaluateHistoricalBacktest } from "@/lib/genui/historical-backtest";
import {
  buildWalletPortfolioStressSpec,
  buildWalletSurgerySpec,
} from "@/lib/genui/presets/wallet-surgery";
import { compileStrategyIR, validateStrategyIR } from "@/lib/strategy-ir";
import type { MultiPoolScanEvidence } from "@/lib/genui/types";
import {
  computeClmmBaseWeight,
  computeQuantMath,
} from "@/lib/harness/quant-calculator";
import {
  createInitialPaperWallet,
  executePaperBuy,
  executePaperSell,
  topUpPaperUsdcTo,
} from "@/lib/paper-wallet";
import { buildDemoPortfolioAnalytics } from "@/lib/portfolio-analytics";
import { computeClmmDepositPreview } from "@/lib/protocol-simulate";
import { computeLpSimulation } from "@/lib/quant";
import { runMonteCarloSimulation } from "@/lib/quant-pro";
import {
  computeSinglePoolImpactPct,
  evaluatePreTradeVerdict,
  KNOWN_MINT_DECIMALS,
  SOL_MINT,
  USDC_MINT,
} from "@/lib/solana-onchain";
import type { WalletSurgeryReport } from "@/lib/solana-wallet-surgery";
import { buildInitialStrategyRun } from "@/lib/strategy-runs";
import { uiAmountToRawString } from "@/lib/swap-utils";
import type { SolanaPool } from "@/lib/types";
import { DEFAULT_NODE_PARAMS, type WhiteboardNodeItem } from "@/whiteboard/types";

const MOCK_SOL_POOL: SolanaPool = {
  observation: { source: "coingecko-pro", observedAt: Date.now() },
  address: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
  name: "SOL / USDC",
  dexId: "orca-whirlpool",
  clmmObservation: { source: "solana-rpc", venue: "orca", slot: 1, observedAt: Date.now(),
    address: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE", baseMint: SOL_MINT, quoteMint: USDC_MINT },
  dexName: "Orca Whirlpool",
  baseSymbol: "SOL",
  baseMint: SOL_MINT,
  baseImageUrl: null,
  quoteSymbol: "USDC",
  quoteMint: USDC_MINT,
  priceUsd: 100,
  priceChange24h: 2.5,
  volume24hUsd: 80_000_000,
  reserveUsd: 40_000_000,
  fdvUsd: 55_000_000_000,
  buys24h: 65_000,
  sells24h: 55_000,
  feeTierBps: 25,
  estimatedBaseApr: 45,
  healthScore: 95,
  healthLabel: "Strong",
  jupiterSwapUrl: "https://jup.ag",
  geckoTerminalUrl: "https://www.geckoterminal.com",
  coingeckoCoinId: "solana",
  poolCreatedAt: null,
  isSolPaired: false,
};

const CBBTC_MINT = "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij";
const WETH_MINT = "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs";
const BONK_MINT = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const ZEC_MINT = "A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS";
const USDY_MINT = "A1KLoBrKBde8Ty9qtNQUtq3C2ortoC3u7twggz7sEto6";

describe("Pure Solana DeFi Business-Logic Audit Regressions (Rules 1-9)", () => {
  it("Rule 1: enforces exact CLMM V3 base-asset ratio, pure capital breakdown, and zero double-counting", () => {
    const w15 = computeClmmBaseWeight(15, 15);
    const w30 = computeClmmBaseWeight(30, 30);
    expect(w15).toBeCloseTo(0.46375, 4);
    expect(w30).toBeCloseTo(0.42944, 4);
    // Symmetric arithmetic ±r NEVER equals 50% and NEVER equals 100%
    expect(w15).toBeLessThan(0.5);
    expect(w30).toBeLessThan(w15);

    const lpIr = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 7_500, denomination: "usd", symbol: "USDC" },
      horizonDays: 90,
      shockRange: { minPct: -40, maxPct: 40 },
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [{ id: "lp_sol", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 30, upperPct: 30, funding: { source: "wallet", weightPct: 100 } }],
    }).ir!;
    const spec = compileStrategyIR(lpIr, {
      pools: [MOCK_SOL_POOL],
      primaryPool: MOCK_SOL_POOL,
      risk: null,
      jupiter: null,
      volatility: null,
    }).spec;
    const ev = evaluateGenUiApp(spec, undefined, buildGenUiMarketContext(MOCK_SOL_POOL));
    expect(ev.formulaErrors).toEqual([]);
    expect(ev.computed.lp_sol_prepUsd + ev.computed.lp_sol_quoteUsd).toBeCloseTo(7_500, 1);
    expect(ev.computed.lp_sol_prepUsd).toBeCloseTo(7_500 * w30, 1);

    const breakdown = ev.widgets.find((w) => w.type === "breakdown");
    expect(breakdown?.type).toBe("breakdown");
    if (breakdown?.type === "breakdown") {
      expect(breakdown.items).toHaveLength(2);
      expect(breakdown.items[0].value).toBeCloseTo(7_500, 1);
    }

    // Pipeline USDC requirement: $7,500 before Step 2, drops to exact quote leg after Step 2 completes!
    const node: WhiteboardNodeItem = {
      id: "node_clmm_audit",
      kind: "genui-app",
      title: "LP SOL/USDC",
      poolAddress: MOCK_SOL_POOL.address,
      collapsed: false,
      expanded: true,
      params: { ...DEFAULT_NODE_PARAMS, capitalUsd: 7_500 },
      genUiApp: spec,
      genUiValues: { capitalUsd: 7_500, rangePct: 30, horizonDays: 90 },
    };
    const flow = buildExecutionFlowFromGenUi({ genUiNode: node, pool: MOCK_SOL_POOL, isVi: true });
    const stepsWithLive = flow.steps.map((step) => ({
      step,
      live: resolveLiveStepMetrics(step, node, MOCK_SOL_POOL),
      alreadyExecuted: false,
    }));
    expect(computePipelineTotalUsdcRequired(stepsWithLive)).toBeCloseTo(7_500, 1);

    // After Step 2 prep swap ($3,220.83) executes, remaining USDC needed is ONLY the quote leg ($4,279.17)
    const afterStep2 = stepsWithLive.map((s, idx) =>
      idx <= 1 ? { ...s, alreadyExecuted: true } : s,
    );
    expect(computePipelineTotalUsdcRequired(afterStep2)).toBeCloseTo(
      7_500 - stepsWithLive[1].live.amountUsd,
      1,
    );

    // Asymmetric deposit preview strictly conserves capital
    const asymPreview = computeClmmDepositPreview(10_000, 100, 20, "SOL", {
      lowerRangePct: 10,
      upperRangePct: 40,
    });
    expect(asymPreview.lowerPriceUsd).toBeCloseTo(90, 2);
    expect(asymPreview.upperPriceUsd).toBeCloseTo(140, 2);
    expect(asymPreview.baseTokenAmount * 100 + asymPreview.quoteUsdAmount).toBeCloseTo(10_000, 1);
  });

  it("Rule 2: enforces exact paper-wallet multi-buy avg entry, partial sell PnL, 100% sell zero dust, and authoritative decimals", () => {
    let wallet = createInitialPaperWallet();

    // Self-buy USDC -> USDC MUST be rejected
    const selfBuy = executePaperBuy(wallet, {
      mint: USDC_MINT,
      symbol: "USDC",
      poolAddress: "pool_usdc",
      usdcSpent: 100,
      tokenReceived: 100,
    });
    expect(selfBuy.ok).toBe(false);

    // Buy 1: $200 @ $100 -> 2.0 SOL (omit decimals intentionally to verify KNOWN_MINT_DECIMALS fallback = 9!)
    const b1 = executePaperBuy(wallet, {
      mint: SOL_MINT,
      symbol: "SOL",
      poolAddress: MOCK_SOL_POOL.address,
      usdcSpent: 200,
      tokenReceived: 2,
    });
    expect(b1.ok).toBe(true);
    if (!b1.ok) return;
    wallet = b1.state;
    expect(wallet.positions[SOL_MINT].decimals).toBe(9);
    expect(wallet.positions[SOL_MINT].avgEntryPriceUsd).toBeCloseTo(100, 6);

    // Buy 2: $300 @ $150 -> 2.0 SOL -> Total 4.0 SOL, cost $500, Avg Entry = $125.00
    const b2 = executePaperBuy(wallet, {
      mint: SOL_MINT,
      symbol: "SOL",
      poolAddress: MOCK_SOL_POOL.address,
      usdcSpent: 300,
      tokenReceived: 2,
    });
    expect(b2.ok).toBe(true);
    if (!b2.ok) return;
    wallet = b2.state;
    expect(wallet.usdcBalance).toBeCloseTo(500, 6);
    expect(wallet.positions[SOL_MINT].amount).toBeCloseTo(4, 6);
    expect(wallet.positions[SOL_MINT].avgEntryPriceUsd).toBeCloseTo(125, 6);

    // Partial Sell: 1.0 SOL @ $160 -> Realized PnL = +$35, remaining 3.0 SOL keeps Avg Entry = $125.00
    const s1 = executePaperSell(wallet, {
      mint: SOL_MINT,
      tokenSold: 1,
      usdcReceived: 160,
    });
    expect(s1.ok).toBe(true);
    if (!s1.ok) return;
    wallet = s1.state;
    expect(s1.trade.realizedPnlUsd).toBeCloseTo(35, 6);
    expect(wallet.cumulativeRealizedPnlUsd).toBeCloseTo(35, 6);
    expect(wallet.usdcBalance).toBeCloseTo(660, 6);
    expect(wallet.positions[SOL_MINT].amount).toBeCloseTo(3, 6);
    expect(wallet.positions[SOL_MINT].avgEntryPriceUsd).toBeCloseTo(125, 6);

    // Full Sell: remaining 3.0 SOL @ $140 -> Realized PnL = 3*(140-125) = +$45, total Realized = +$80, 0 dust
    const s2 = executePaperSell(wallet, {
      mint: SOL_MINT,
      tokenSold: 3,
      usdcReceived: 420,
    });
    expect(s2.ok).toBe(true);
    if (!s2.ok) return;
    wallet = s2.state;
    expect(wallet.positions[SOL_MINT]).toBeUndefined();
    expect(wallet.usdcBalance).toBeCloseTo(1_080, 6);
    expect(wallet.cumulativeRealizedPnlUsd).toBeCloseTo(80, 6);

    // Top-up Demo wallet to $5,000 updates depositedUsdc baseline accurately (PnL remains exactly +$80!)
    const topped = topUpPaperUsdcTo(wallet, 5_000);
    const snap = buildDemoPortfolioAnalytics(topped, { [SOL_MINT]: 100 });
    expect(snap.availableUsdcUsd).toBeCloseTo(5_000, 2);
    expect(snap.baselineUsdc).toBeCloseTo(4_920, 2);
    expect(snap.totalPnlUsd).toBeCloseTo(80, 2);

    // Empty $0 wallet must report 0% risky share & "low" risk (not 100% high!)
    const emptyWallet = {
      ...createInitialPaperWallet(),
      usdcBalance: 0,
      depositedUsdc: 0,
    };
    const emptySnap = buildDemoPortfolioAnalytics(emptyWallet, { [SOL_MINT]: 100 });
    expect(emptySnap.totalEquityUsd).toBe(0);
    expect(emptySnap.riskySharePct).toBe(0);
    expect(emptySnap.riskLevel).toBe("low");
  });

  it("Rule 3: enforces zero out-of-range backtest fees, strict APR monotonicity in quant.ts, and barrier survival in Monte Carlo", () => {
    // 1. Out-of-range days earn ZERO LP fees in 90d historical backtest
    const candles = [
      { t: 1, d: "D1", c: 100 },
      { t: 2, d: "D2", c: 100 },
      { t: 3, d: "D3", c: 160 }, // far above +15% ($115) -> OOR
      { t: 4, d: "D4", c: 170 }, // far above +15% -> OOR
      { t: 5, d: "D5", c: 180 }, // far above +15% -> OOR
    ];
    const bt = evaluateHistoricalBacktest(
      {
        type: "historical-backtest",
        title: "OOR Fee Test",
        strategy: "clmm-lp",
        symbol: "SOL",
        capitalVar: "capitalUsd",
        rangeVar: "rangePct",
        baseAprVar: "baseAprPct",
        candles,
      },
      { capitalUsd: 10_000, rangePct: 15, baseAprPct: 45 },
    );
    // Points 2, 3, 4 are above $115 -> LP value & cumulative fees MUST freeze identically!
    expect(bt.points[2].inRange).toBe(false);
    expect(bt.points[3].inRange).toBe(false);
    expect(bt.points[4].inRange).toBe(false);
    expect(bt.points[3].strategyUsd).toBe(bt.points[2].strategyUsd);
    expect(bt.points[4].strategyUsd).toBe(bt.points[2].strategyUsd);

    // 2. Widening range in quant.ts computeLpSimulation strictly decreases estFeeApr
    const narrow = computeLpSimulation({
      pool: MOCK_SOL_POOL,
      candles: [],
      capitalUsd: 5_000,
      rangeMinPct: -10,
      rangeMaxPct: 10,
    });
    const mid = computeLpSimulation({
      pool: MOCK_SOL_POOL,
      candles: [],
      capitalUsd: 5_000,
      rangeMinPct: -25,
      rangeMaxPct: 25,
    });
    const wide = computeLpSimulation({
      pool: MOCK_SOL_POOL,
      candles: [],
      capitalUsd: 5_000,
      rangeMinPct: -50,
      rangeMaxPct: 50,
    });
    expect(narrow.estFeeApr).toBeGreaterThan(mid.estFeeApr!);
    expect(mid.estFeeApr).toBeGreaterThan(wide.estFeeApr!);

    // 3. Monte Carlo barrier survival is strictly tighter for narrower bounds
    const observed = [100, 103, 99, 102, 104, 97, 95, 101, 99].map((close, i) => ({
      timestamp: 1_700_000_000 + i * 86_400, dateLabel: String(i), open: close, high: close, low: close, close, volume: 1,
    }));
    const mcTight = runMonteCarloSimulation({
      candles: observed,
      spotPrice: 100,
      capitalUsd: 5_000,
      rangeMinPct: -5,
      rangeMaxPct: 5,
      feeAprPct: 45,
      horizonDays: 30,
      paths: 600,
      seed: 42,
    });
    const mcWide = runMonteCarloSimulation({
      candles: observed,
      spotPrice: 100,
      capitalUsd: 5_000,
      rangeMinPct: -40,
      rangeMaxPct: 60,
      feeAprPct: 45,
      horizonDays: 30,
      paths: 600,
      seed: 42,
    });
    expect(mcTight.probStayInRangePct).toBeLessThan(mcWide.probStayInRangePct);
  });

  it("Rule 4: enforces Kamino accrued borrow interest, HF < 1.0 liquidation alert, and pure equity+debt breakdown", () => {
    const res = computeQuantMath({
      mode: "borrow_liquidation",
      collateralQty: 100,
      collateralPriceUsd: 100,
      debtUsd: 8_200,
      liquidationThreshold: 0.8,
      borrowAprPct: 12,
      yieldAprPct: 20,
      monthlyWithdrawalUsd: 0,
      horizonDays: 90,
    });
    // Collateral $10,000 * 0.80 = $8,000 < $8,200 debt -> HF < 1.0 (LIQUIDATED!)
    expect(res.metrics.healthFactor).toBeLessThan(1);
    expect(res.metrics.horizonDebtUsd).toBeGreaterThan(8_200);
    expect(res.metrics.horizonHealthFactor).toBeLessThan(res.metrics.healthFactor);
    expect(res.metrics.horizonLiquidationPriceUsd).toBeGreaterThan(res.metrics.liquidationPriceUsd);
    expect(res.metrics.isLiquidated).toBe(1);
    expect(res.summary).not.toContain("--");
    expect(res.summary).toContain("LIQUIDATION WARNING");

    // Fallback Kamino GenUI spec must NOT pad LTV collateral with unearned future fees
    // Own $5,000 @ 5x leverage = $25,000 total ($20,000 debt); at -20% shock, LP value drops below $20k/0.82 -> HF < 1.0!
    const spec = buildLeverageLpCashflowFallbackSpec(MOCK_SOL_POOL);
    const ev = evaluateGenUiApp(
      spec,
      { equityUsd: 5_000, leverage: 5, priceMovePct: -20, holdDays: 30 },
      buildGenUiMarketContext(MOCK_SOL_POOL),
    );
    expect(ev.formulaErrors).toEqual([]);
    expect(ev.computed.healthFactor).toBeLessThan(1.0);
    expect(ev.activeDangerCount).toBeGreaterThanOrEqual(1);
    const breakdown = ev.widgets.find((w) => w.type === "breakdown");
    expect(breakdown?.type).toBe("breakdown");
    if (breakdown?.type === "breakdown") {
      const total = breakdown.items.reduce((s, i) => s + i.value, 0);
      expect(total).toBeCloseTo(25_000, 1); // Own Equity ($5,000) + Borrowed Debt ($20,000) = 100%
    }
  });

  it("Rule 5: enforces strict floor truncation in uiAmountToRawString, authoritative Solana decimals, and zero-TVL 99.99% impact", () => {
    // Must NEVER round up above user's on-chain lamport balance
    expect(uiAmountToRawString(1.9999999, 6)).toBe("1999999");
    expect(uiAmountToRawString(0.001234569, 8)).toBe("123456");
    expect(uiAmountToRawString(1.2345678999, 9)).toBe("1234567899");
    expect(uiAmountToRawString(123.456789, 5)).toBe("12345678");

    // Authoritative Solana mint decimals
    expect(KNOWN_MINT_DECIMALS[SOL_MINT]).toBe(9);
    expect(KNOWN_MINT_DECIMALS[USDC_MINT]).toBe(6);
    expect(KNOWN_MINT_DECIMALS[CBBTC_MINT]).toBe(8);
    expect(KNOWN_MINT_DECIMALS[WETH_MINT]).toBe(8);
    expect(KNOWN_MINT_DECIMALS[NVDAX_SOLANA_MINT]).toBe(8);
    expect(KNOWN_MINT_DECIMALS[PAXG_SOLANA_MINT]).toBe(6); // Token-2022 PAXG
    expect(KNOWN_MINT_DECIMALS["C6oFsE8nXRDThzrMEQ5SxaNFGKoyyfWDDVPw37JKvPTe"]).toBe(8); // Wormhole PAXG
    expect(KNOWN_MINT_DECIMALS[BONK_MINT]).toBe(5);

    // Minimum Received exact formula
    const outAmount = 12.3456;
    const slippageBps = 50; // 0.5%
    expect(outAmount * (1 - slippageBps / 10_000)).toBeCloseTo(12.283872, 6);

    // Dead $0 TVL pool MUST report 99.99% impact (not diluted by a fake $2,500 floor!)
    expect(computeSinglePoolImpactPct(100, 0, 25)).toBe(99.99);
    expect(computeSinglePoolImpactPct(1_000, 50, 25)).toBeGreaterThan(90);
  });

  it("Rule 6: enforces execution-flow Wallet Surgery sell->buy sequencing, non-inverted PAXG weights, and Jito routing priority", () => {
    const candles = Array.from({ length: 10 }, (_, idx) => ({
      t: idx + 1,
      d: `D${idx + 1}`,
      c: 100 * (1 + Math.sin(idx) * 0.15),
    }));

    const riskyReport: WalletSurgeryReport = {
      address: "DemoWallet111111111111111111111111111111111",
      label: "Demo Wallet",
      source: "demo-wallet",
      rpcSource: "demo",
      totalValueUsd: 10_000,
      riskyBeforeUsd: 8_000,
      goldBeforeUsd: 1_000,
      stableBeforeUsd: 1_000,
      riskySharePct: 80,
      tokenCount: 3,
      token2022Count: 0,
      redFlagCount: 0,
      topRiskSymbol: "SOL",
      topRiskSharePct: 80,
      maxExitSlippagePct: 0.05,
      auditedHoldings: [
        {
          mint: SOL_MINT,
          symbol: "SOL",
          name: "Solana",
          amount: 80,
          valueUsd: 8_000,
          weightPct: 80,
          bucket: "risky",
          tokenProgram: "native-sol",
          hasPermanentDelegate: false,
          mintAuthorityActive: false,
          freezeAuthorityActive: false,
          transferFeeBps: 0,
          exitSlippagePct: 0.05,
          riskLevel: "ok",
          flagsVi: [],
          flagsEn: [],
        },
      ],
      solCandles90d: candles,
      goldCandles90d: candles.map((c) => ({ t: c.t, c: 2_600 })),
      fetchedAt: new Date().toISOString(),
    };

    riskyReport.ledger = walletLedger({ ...riskyReport, solBalance: 80, solPriceUsd: 100,
      holdings: [
        { ...riskyReport.auditedHoldings[0], priceUsd: 100, decimals: 9 },
        { mint: priceOfGold.baseMint, symbol: "PAXG", name: "PAXG", amount: 0.4, priceUsd: 2500,
          decimals: 6, valueUsd: 1000, tokenProgram: "token-2022" },
        { mint: USDC_MINT, symbol: "USDC", name: "USDC", amount: 1000, priceUsd: 1,
          decimals: 6, valueUsd: 1000, tokenProgram: "spl-token" },
      ] });
    const surgerySpec = buildWalletSurgerySpec({
      report: riskyReport,
      pool: MOCK_SOL_POOL,
      rebalanceTargetPool: priceOfGold,
      isVi: true,
    });
    const surgeryNode: WhiteboardNodeItem = {
      id: "node_surgery",
      kind: "genui-app",
      title: "Phẫu thuật ví Demo",
      poolAddress: priceOfGold.address,
      collapsed: false,
      expanded: true,
      params: { ...DEFAULT_NODE_PARAMS },
      genUiApp: surgerySpec,
      genUiValues: { rebalanceShiftPct: 40, goldSharePct: 50, crashShockPct: -30 },
    };
    const surgeryFlow = buildExecutionFlowFromGenUi({
      genUiNode: surgeryNode,
      pool: priceOfGold,
      allPools: [MOCK_SOL_POOL, priceOfGold],
      isVi: true,
    });
    expect(surgeryFlow.steps[1].actionKind).toBe("sell");
    expect(surgeryFlow.steps[1].inputSymbol).toBe("SOL");
    expect(surgeryFlow.steps[1].outputSymbol).toBe("USDC");
    expect(surgeryFlow.steps[1].amountUsd).toBeCloseTo(3_200, 1); // 40% of $8,000
    expect(surgeryFlow.steps[2].fundedByPriorSell).toBe(true);
    expect(surgeryFlow.steps[2].outputSymbol).toBe("PAXG");
    expect(surgeryFlow.steps[2].amountUsd).toBeCloseTo(1_600, 1); // 50% of $3,200
    // Funded entirely from prior sale -> requires $0 new USDC!
    expect(
      computePipelineTotalUsdcRequired(
        surgeryFlow.steps.map((step) => ({
          step,
          live: resolveLiveStepMetrics(step, surgeryNode, priceOfGold),
        })),
      ),
    ).toBe(0);

    // 2. JitoSOL comparison prompt mentioning Kamino must still route to Jito Stake Pool
    const jitoCompareFlow = buildExecutionFlowFromGenUi({
      genUiNode: null,
      pool: MOCK_SOL_POOL,
      prompt: "So sánh stake JitoSOL an toàn thay vì vay đòn bẩy Kamino $4,000",
      isVi: true,
    });
    expect(jitoCompareFlow.steps.some((s) => s.protocol === "jito")).toBe(true);
    expect(jitoCompareFlow.steps.find((s) => s.protocol === "jito")?.outputMint).toBe(
      JITOSOL_SOLANA_MINT,
    );

    // 3. Pure PAXG allocation never inverts PAXG/SOL weights
    const paxgIr = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 10_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -30, maxPct: 40 },
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [
        { id: "gold", kind: "spot", asset: "PAXG", funding: { source: "wallet", weightPct: 80 } },
        { id: "cash", kind: "reserve", asset: "USDC", funding: { source: "wallet", weightPct: 20 } },
      ],
    }).ir!;
    const paxgSpec = compileStrategyIR(paxgIr, {
      pools: [priceOfGold], primaryPool: priceOfGold, risk: null, jupiter: null, volatility: null,
    }).spec;
    const paxgNode: WhiteboardNodeItem = {
      id: "node_paxg_only",
      kind: "genui-app",
      title: "Phòng vệ vàng PAXG",
      poolAddress: priceOfGold.address,
      collapsed: false,
      expanded: true,
      params: { ...DEFAULT_NODE_PARAMS },
      genUiApp: paxgSpec,
      genUiValues: { capitalUsd: 10_000, w_gold: 80 },
    };
    const paxgFlow = buildExecutionFlowFromGenUi({
      genUiNode: paxgNode,
      pool: priceOfGold,
      prompt: "Mua 80% vàng PAXG + giữ 20% USDC phòng thủ",
      isVi: true,
    });
    const paxgStep = paxgFlow.steps.find((s) => s.protocol === "jupiter" && s.outputMint === PAXG_SOLANA_MINT);
    expect(paxgStep?.amountUsd).toBe(8_000);
    expect(paxgFlow.steps.find(s => s.protocol === "reserve")).toMatchObject({ outputMint: USDC_MINT, amountUsd: 2_000 });

    // 4. StrategyRunRecord records exact pipeline capital
    const run = buildInitialStrategyRun({
      config: surgeryFlow,
      resolvedAmounts: Object.fromEntries(
        surgeryFlow.steps.map((s) => [s.id, { amountUsd: s.amountUsd }]),
      ),
      executionMode: "batch",
      tradingMode: "demo",
      entryPriceUsd: 100,
    });
    expect(run.capitalUsd).toBeGreaterThan(0);
  });

  it("Rule 7: protects trusted RWA/bridged/stable assets from false RED flags while blocking dead/extreme-impact tokens", () => {
    for (const [mint, symbol, isT22, hook, freeze] of [
      [CBBTC_MINT, "cbBTC", false, false, true],
      [NVDAX_SOLANA_MINT, "NVDAx", true, true, true],
      [ZEC_MINT, "ZEC", false, false, false],
      [USDY_MINT, "USDY", false, false, true],
    ] as const) {
      const verdict = evaluatePreTradeVerdict({
        baseMint: mint,
        baseSymbol: symbol,
        mintAuthorityActive: true,
        freezeAuthorityActive: freeze,
        isToken2022: isT22,
        hasTransferHook: hook,
        tvlUsd: 5_000_000,
        jupiterImpactPct: 0.12,
        tradeAmountUsd: 1_000,
      });
      expect(verdict.level, `${symbol} must NOT be falsely flagged danger`).not.toBe("danger");
    }

    // Dead/unroutable memecoin MUST trigger danger even if mint/freeze are revoked
    const deadTokenVerdict = evaluatePreTradeVerdict({
      baseMint: "DeadMeme11111111111111111111111111111111111",
      baseSymbol: "RUGME",
      mintAuthorityActive: false,
      freezeAuthorityActive: false,
      tvlUsd: 0,
      jupiterImpactPct: null,
      noSellLiquidity: true,
      tradeAmountUsd: 500,
    });
    expect(deadTokenVerdict.level).toBe("danger");
    expect(deadTokenVerdict.checks.find((c) => c.id === "slippage")?.status).toBe("fail");

    // Missing both Jupiter quote and TVL MUST NOT silently pass green 0.00%
    const unverifiedVerdict = evaluatePreTradeVerdict({
      baseMint: "UnknownMint11111111111111111111111111111111",
      baseSymbol: "MYST",
      mintAuthorityActive: false,
      freezeAuthorityActive: false,
      tvlUsd: null,
      jupiterImpactPct: null,
      tradeAmountUsd: 500,
    });
    expect(unverifiedVerdict.checks.find((c) => c.id === "slippage")?.status).not.toBe("pass");
  });

  it("Rule 8: conserves total wallet value in Wallet Surgery across volatile, 100% USDC, and 100% PAXG wallets", () => {
    const candles = Array.from({ length: 12 }, (_, idx) => ({
      t: idx + 1,
      d: `D${idx + 1}`,
      c: 100 * (1 + Math.sin(idx) * 0.18),
    }));
    const goldCandles = candles.map((c, idx) => ({
      t: c.t,
      c: 2_600 * (1 + idx * 0.005),
    }));

    // 100% USDC wallet (Demo default $1,000) -> deploy-from-stable
    const usdcReport: WalletSurgeryReport = {
      address: "DemoWallet111111111111111111111111111111111",
      label: "Demo Wallet",
      source: "demo-wallet",
      rpcSource: "demo",
      totalValueUsd: 1_000,
      riskyBeforeUsd: 0,
      goldBeforeUsd: 0,
      stableBeforeUsd: 1_000,
      riskySharePct: 0,
      tokenCount: 1,
      token2022Count: 0,
      redFlagCount: 0,
      topRiskSymbol: "USDC",
      topRiskSharePct: 100,
      maxExitSlippagePct: 0,
      auditedHoldings: [],
      solCandles90d: candles,
      goldCandles90d: goldCandles,
      fetchedAt: new Date().toISOString(),
    };
    const usdcSpec = buildWalletSurgerySpec({
      report: usdcReport,
      pool: MOCK_SOL_POOL,
      isVi: true,
    });
    const evUsdc = evaluateGenUiApp(usdcSpec, undefined, buildGenUiMarketContext(MOCK_SOL_POOL));
    expect(evUsdc.formulaErrors).toEqual([]);
    expect(
      evUsdc.computed.riskyAfterUsd + evUsdc.computed.goldAfterUsd + evUsdc.computed.stableAfterUsd,
    ).toBeCloseTo(1_000, 2);

    // 90d Backtest on 100% USDC wallet MUST NOT be two identical flat $1,000 lines!
    const btWidget = evUsdc.widgets.find((w) => w.type === "historical-backtest");
    expect(btWidget?.type).toBe("historical-backtest");
    if (btWidget?.type === "historical-backtest") {
      const anyDivergence = btWidget.points.some(
        (pt) => Math.abs(pt.strategyUsd - pt.benchmarkUsd) > 1,
      );
      expect(anyDivergence).toBe(true);
    }

    // 100% PAXG wallet -> deploy-from-gold (exact conservation!)
    const goldReport: WalletSurgeryReport = {
      ...usdcReport,
      totalValueUsd: 5_000,
      goldBeforeUsd: 5_000,
      stableBeforeUsd: 0,
      topRiskSymbol: "PAXG",
    };
    const goldSpec = buildWalletSurgerySpec({
      report: goldReport,
      pool: MOCK_SOL_POOL,
      isVi: true,
    });
    const evGold = evaluateGenUiApp(goldSpec, undefined, buildGenUiMarketContext(MOCK_SOL_POOL));
    expect(evGold.formulaErrors).toEqual([]);
    expect(
      evGold.computed.riskyAfterUsd + evGold.computed.goldAfterUsd + evGold.computed.stableAfterUsd,
    ).toBeCloseTo(5_000, 2);
  });

  it("Rule 9: prevents -$0.00 sign glitches, 150% phantom stress allocations, and unbounded LP upside", () => {
    // No "-$0.00" glitch on tiny negative floats
    expect(formatUsdCompact(-0.001)).toBe("$0.00");
    expect(formatUsdCompact(-0.0049)).toBe("$0.00");
    expect(formatUsdCompact(-0.001)).not.toContain("-");
    expect(formatUsdCompact(-0.01)).toBe("-$0.01");

    // Wallet Portfolio Stress caps LP + Hedge + Spot strictly at 100% even if sliders exceed 100%
    const stressSpec = buildWalletPortfolioStressSpec(MOCK_SOL_POOL, 10_000, true);
    const evMax = evaluateGenUiApp(
      stressSpec,
      { portfolioUsd: 10_000, lpAllocPct: 80, hedgeAllocPct: 70, solShockPct: 0, horizonDays: 90 },
      buildGenUiMarketContext(MOCK_SOL_POOL),
    );
    expect(evMax.formulaErrors).toEqual([]);
    expect(
      evMax.computed.effLpAllocPct + evMax.computed.effHedgeAllocPct + evMax.computed.spotWeightPct,
    ).toBeCloseTo(100, 2);
    // At 0% shock, hedge value equals exact allocated principal (no phantom PAXG crash gain at 0% shock!)
    const hedgePrincipal = 10_000 * (evMax.computed.effHedgeAllocPct / 100);
    expect(evMax.computed.hedgeValueUsd).toBeCloseTo(hedgePrincipal, 2);
    expect(evMax.computed.hedgedValueUsd - evMax.computed.lpFeesUsd).toBeCloseTo(10_000, 2);

    // Multi-Pool Loss-Budget floors budgetRatio >= 0 and uses exact V3 base leg <= LP capital
    const scan: MultiPoolScanEvidence = {
      scannedCount: 10,
      filteredOutCount: 2,
      jupiterSlippagePct: 0.08,
      primaryCrypto: {
        pool: MOCK_SOL_POOL,
        category: "crypto-major",
        sigmaAnnualPct: 78,
        maxDrawdown90dPct: -28,
        smoothAprTightPct: 120,
        smoothAprMidPct: 80,
        smoothAprWidePct: 55,
      },
      secondaryCrypto: null,
      goldRwa: { pool: priceOfGold, category: "rwa-gold", sigmaAnnualPct: null, maxDrawdown90dPct: null,
        smoothAprWidePct: 0, smoothAprMidPct: 0, smoothAprTightPct: 0 },
      equityRwa: null,
      solCandles90d: [],
      goldCandles90d: [],
      ohlcvSource: "coingecko-pro",
    };
    const budgetIr = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 10_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 90,
      shockRange: { minPct: -30, maxPct: 30 },
      maxLossUsd: 500,
      crashShockPct: -30,
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [],
    }).ir!;
    const budgetSpec = compileStrategyIR(budgetIr, {
      pools: [MOCK_SOL_POOL, priceOfGold],
      primaryPool: MOCK_SOL_POOL,
      risk: null,
      jupiter: null,
      volatility: null,
      multiPoolScan: scan,
    }).spec;
    const evBudget = evaluateGenUiApp(
      budgetSpec,
      { capitalUsd: 10_000, maxLossBudgetUsd: 500, horizonDays: 90 },
      buildGenUiMarketContext(MOCK_SOL_POOL),
    );
    expect(evBudget.formulaErrors).toEqual([]);
    const cards = evBudget.widgets.find((w) => w.type === "strategy-cards");
    expect(cards?.type).toBe("strategy-cards");
    if (cards?.type === "strategy-cards") {
      for (const opt of cards.options) {
        expect(opt.lpWeightPct + opt.goldWeightPct + opt.usdcWeightPct).toBeCloseTo(100, 1);
        expect(opt.swapAmountUsd).toBeGreaterThanOrEqual(0);
        // Swap leg is exact V3 base share (~44.76% of LP), strictly <= LP capital
        expect(opt.swapAmountUsd).toBeLessThanOrEqual((10_000 * opt.lpWeightPct) / 100 + 1);
      }
    }
  });
});
