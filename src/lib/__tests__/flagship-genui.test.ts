import { describe, expect, it } from "vitest";
import {
  buildExecutionFlowFromGenUi,
} from "@/lib/execution-flow";
import {
  buildGenUiMarketContext,
  evaluateGenUiApp,
  type EvaluatedHistoricalBacktestWidget,
  type EvaluatedStrategyCardsWidget,
} from "@/lib/genui-engine";
import {
  evaluateHistoricalBacktest,
  type HistoricalCandlePoint,
  type HistoricalGoldPoint,
} from "@/lib/genui/historical-backtest";
import {
  classifyPromptIntent,
  extractParamOverrides,
  isHistoricalBacktestPrompt,
  isMultiPoolStrategyPrompt,
  isQuickVerdictPrompt,
  isWalletSurgeryPrompt,
} from "@/lib/genui/intent";
import {
  attachHistoricalBacktestIfAvailable,
  buildClmmLpVsHodlSpec,
  buildMultiPoolLossBudgetSpec,
  buildWalletSurgerySpec,
} from "@/lib/genui/presets";
import type { MultiPoolScanEvidence } from "@/lib/genui/types";
import { verifyGenUiSpecMath } from "@/lib/harness/math-verifier";
import { verifySpecSemanticFidelity } from "@/lib/harness/semantic-fidelity";
import { DEFAULT_NODE_PARAMS } from "@/whiteboard/types";
import type { WalletSurgeryReport } from "@/lib/solana-wallet-surgery";
import type { SolanaPool } from "@/lib/types";

function makePool(overrides: Partial<SolanaPool> = {}): SolanaPool {
  return {
    address: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
    name: "SOL / USDC",
    baseSymbol: "SOL",
    quoteSymbol: "USDC",
    baseMint: "So11111111111111111111111111111111111111112",
    quoteMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    dexId: "orca",
    dexName: "Orca",
    priceUsd: 80,
    priceChange24h: -2.4,
    volume24hUsd: 85_000_000,
    reserveUsd: 18_500_000,
    fdvUsd: 38_000_000_000,
    buys24h: 12_000,
    sells24h: 11_500,
    poolCreatedAt: "2023-01-01T00:00:00Z",
    feeTierBps: 25,
    estimatedBaseApr: 95,
    healthScore: 95,
    healthLabel: "Strong",
    isSolPaired: false,
    geckoTerminalUrl: "https://www.geckoterminal.com/solana/pools/test",
    jupiterSwapUrl: "https://jup.ag/swap/USDC-SOL",
    ...overrides,
  };
}

function makeSampleCandles90d(): HistoricalCandlePoint[] {
  // Deterministic 90-day realistic price path starting at $90, swinging between $65 and $112
  const out: HistoricalCandlePoint[] = [];
  let price = 90;
  for (let i = 0; i < 90; i += 1) {
    const wave = Math.sin(i * 0.22) * 0.032 + Math.cos(i * 0.09) * 0.015;
    price = Math.max(45, Number((price * (1 + wave - 0.0015)).toFixed(2)));
    out.push({
      t: 1760000000 + i * 86400,
      d: `D${i + 1}`,
      c: price,
      h: Number((price * 1.02).toFixed(2)),
      l: Number((price * 0.98).toFixed(2)),
    });
  }
  return out;
}

function makeGoldCandles90d(): HistoricalGoldPoint[] {
  const out: HistoricalGoldPoint[] = [];
  let price = 2650;
  for (let i = 0; i < 90; i += 1) {
    price = Number((price * (1 + 0.0005 + Math.sin(i * 0.15) * 0.004)).toFixed(2));
    out.push({ t: 1760000000 + i * 86400, c: price });
  }
  return out;
}

describe("Flagship Intent Routing & Parameter Extraction", () => {
  it("routes multi-pool loss-budget prompt without hijacking into Quick Verdict", () => {
    const prompt =
      "Tôi có $3,000 muốn kiếm dòng tiền 30 ngày trên Solana nhưng không muốn lỗ quá $300 nếu thị trường sập — tự quét các pool uy tín đề xuất 3 phương án giúp tôi";
    expect(isMultiPoolStrategyPrompt(prompt)).toBe(true);
    expect(isQuickVerdictPrompt(prompt)).toBe(false);
    const ov = extractParamOverrides(prompt);
    expect(ov.capitalUsd).toBe(3000);
    expect(ov.maxLossUsd).toBe(300);
    expect(ov.horizonDays).toBe(30);
  });

  it("routes wallet surgery prompt and resolves toly.sol address", () => {
    const prompt =
      "Phẫu thuật ví thật toly.sol: kiểm tra Token-2022, trượt giá thoát lệnh Jupiter và mô phỏng tái cân bằng Trước → Sau với Vàng PAXG + USDC";
    expect(isWalletSurgeryPrompt(prompt)).toBe(true);
    expect(isQuickVerdictPrompt(prompt)).toBe(false);
    const ov = extractParamOverrides(prompt);
    expect(ov.walletAddress).toBe("86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY");
  });

  it("routes 90-day historical backtest prompt accurately", () => {
    const prompt =
      "Backtest 90 ngày lịch sử thật CoinGecko Pro cho chiến lược LP SOL/USDC ±15% vốn $5,000 so với giữ Spot HODL";
    expect(isHistoricalBacktestPrompt(prompt)).toBe(true);
    expect(isQuickVerdictPrompt(prompt)).toBe(false);
  });
});

describe("Flagship 1: AI Multi-Pool 3-Strategy Loss-Budget Desk", () => {
  const solPool = makePool();
  const jupPool = makePool({
    address: "JupPoolAddr11111111111111111111111111111111",
    name: "JUP / USDC",
    baseSymbol: "JUP",
    priceUsd: 0.72,
    reserveUsd: 6_200_000,
    estimatedBaseApr: 120,
  });
  const paxgPool = makePool({
    address: "PaxgPoolAddr1111111111111111111111111111111",
    name: "PAXG / USDC",
    baseSymbol: "PAXG",
    priceUsd: 2740,
    reserveUsd: 4_800_000,
    estimatedBaseApr: 12,
  });

  const scan: MultiPoolScanEvidence = {
    primaryCrypto: {
      pool: solPool,
      category: "crypto-major",
      sigmaAnnualPct: 78.4,
      maxDrawdown90dPct: -34.2,
      smoothAprWidePct: 52.4,
      smoothAprMidPct: 76.8,
      smoothAprTightPct: 118.5,
    },
    secondaryCrypto: {
      pool: jupPool,
      category: "crypto-eco",
      sigmaAnnualPct: 96.1,
      maxDrawdown90dPct: -41.5,
      smoothAprWidePct: 64.2,
      smoothAprMidPct: 91.4,
      smoothAprTightPct: 136.2,
    },
    goldRwa: {
      pool: paxgPool,
      category: "rwa-gold",
      sigmaAnnualPct: 14.5,
      maxDrawdown90dPct: -6.1,
      smoothAprWidePct: 9.2,
      smoothAprMidPct: 12.1,
      smoothAprTightPct: 18.4,
    },
    equityRwa: null,
    scannedCount: 24,
    filteredOutCount: 5,
    jupiterSlippagePct: 0.04,
    solCandles90d: makeSampleCandles90d(),
    goldCandles90d: makeGoldCandles90d(),
    ohlcvSource: "coingecko-pro",
  };

  it("passes 5/5 AST Math Verifier and sizes Balanced crash loss inside $300 budget", () => {
    const spec = buildMultiPoolLossBudgetSpec({
      scan,
      capitalUsd: 3_000,
      maxLossUsd: 300,
      horizonDays: 30,
      isVi: true,
    });
    const audit = verifyGenUiSpecMath(spec, solPool);
    expect(audit.verified, audit.issues.join("; ")).toBe(true);
    expect(audit.checksPassed).toBe(5);

    const ctx = buildGenUiMarketContext(solPool);
    const eval300 = evaluateGenUiApp(spec, undefined, ctx);
    const cards300 = eval300.widgets.find(
      (w): w is EvaluatedStrategyCardsWidget => w.type === "strategy-cards",
    );
    expect(cards300).toBeDefined();
    expect(cards300!.options).toHaveLength(3);

    const safe300 = cards300!.options.find((o) => o.id === "safe")!;
    const bal300 = cards300!.options.find((o) => o.id === "balanced")!;
    const agg300 = cards300!.options.find((o) => o.id === "yield")!;

    expect(Math.abs(safe300.crashLossUsd)).toBeLessThanOrEqual(300);
    expect(Math.abs(bal300.crashLossUsd)).toBeLessThanOrEqual(301);
    expect(bal300.withinBudget).toBe(true);
    expect(agg300.expectedYieldUsd).toBeGreaterThan(bal300.expectedYieldUsd);
    expect(bal300.expectedYieldUsd).toBeGreaterThan(safe300.expectedYieldUsd);

    // Dragging Max Loss Budget from $300 -> $600 dynamically raises Balanced LP allocation & cashflow
    const eval600 = evaluateGenUiApp(
      spec,
      { capitalUsd: 3_000, maxLossBudgetUsd: 600, horizonDays: 30, goldShareOfHedgePct: 40 },
      ctx,
    );
    const cards600 = eval600.widgets.find(
      (w): w is EvaluatedStrategyCardsWidget => w.type === "strategy-cards",
    )!;
    const bal600 = cards600.options.find((o) => o.id === "balanced")!;
    expect(bal600.lpWeightPct).toBeGreaterThan(bal300.lpWeightPct);
    expect(bal600.expectedYieldUsd).toBeGreaterThan(bal300.expectedYieldUsd);
    expect(Math.abs(bal600.crashLossUsd)).toBeLessThanOrEqual(601);
  });

  it("respects tight $50 loss budget on $3,000 capital (allows 0% LP weight & caps gold weight)", () => {
    const tightSpec = buildMultiPoolLossBudgetSpec({
      scan,
      capitalUsd: 3_000,
      maxLossUsd: 50,
      horizonDays: 30,
      isVi: true,
    });
    const ctx = buildGenUiMarketContext(solPool);
    const evTight = evaluateGenUiApp(
      tightSpec,
      { capitalUsd: 3_000, maxLossBudgetUsd: 50, horizonDays: 30, goldShareOfHedgePct: 40 },
      ctx,
    );
    const cardsTight = evTight.widgets.find(
      (w): w is EvaluatedStrategyCardsWidget => w.type === "strategy-cards",
    )!;
    const safeTight = cardsTight.options.find((o) => o.id === "safe")!;
    const balTight = cardsTight.options.find((o) => o.id === "balanced")!;
    expect(Math.abs(safeTight.crashLossUsd)).toBeLessThanOrEqual(50.5);
    expect(Math.abs(balTight.crashLossUsd)).toBeLessThanOrEqual(50.5);
    expect(safeTight.lpWeightPct + safeTight.goldWeightPct + safeTight.usdcWeightPct).toBeCloseTo(100, 1);
    expect(balTight.lpWeightPct + balTight.goldWeightPct + balTight.usdcWeightPct).toBeCloseTo(100, 1);
  });
});

describe("Flagship 2: Real 90-Day Historical OHLCV Backtest Engine", () => {
  const candles = makeSampleCandles90d();
  const goldCandles = makeGoldCandles90d();

  it("replays 90d CLMM LP instantaneously and increases In-Range % when widening range", () => {
    const tight = evaluateHistoricalBacktest(
      {
        type: "historical-backtest",
        title: "CLMM 90d",
        strategy: "clmm-lp",
        symbol: "SOL",
        candles,
      },
      { capitalUsd: 5_000, rangePct: 10, baseAprPct: 90 },
    );
    const wide = evaluateHistoricalBacktest(
      {
        type: "historical-backtest",
        title: "CLMM 90d",
        strategy: "clmm-lp",
        symbol: "SOL",
        candles,
      },
      { capitalUsd: 5_000, rangePct: 40, baseAprPct: 90 },
    );

    expect(tight.daysCount).toBe(90);
    expect(tight.points).toHaveLength(90);
    expect(tight.inRangePct).toBeGreaterThanOrEqual(0);
    expect(tight.inRangePct).toBeLessThanOrEqual(100);
    expect(tight.maxDrawdownPct).toBeLessThanOrEqual(0);
    expect(wide.inRangePct).toBeGreaterThanOrEqual(tight.inRangePct);
  });

  it("embeds live 90d backtest inside buildClmmLpVsHodlSpec and passes 5/5 Math Verifier", () => {
    const solPool = makePool();
    const spec = buildClmmLpVsHodlSpec({
      pool: solPool,
      capitalUsd: 5_000,
      rangePct: 15,
      horizonDays: 90,
      isVi: true,
      candles90d: candles,
      ohlcvSource: "coingecko-pro",
    });
    const audit = verifyGenUiSpecMath(spec, solPool);
    expect(audit.verified, audit.issues.join("; ")).toBe(true);
    expect(audit.checksPassed).toBe(5);

    const ctx = buildGenUiMarketContext(solPool);
    const ev15 = evaluateGenUiApp(spec, { capitalUsd: 5_000, rangePct: 15, horizonDays: 90, baseAprPct: 95, shockPct: 0 }, ctx);
    const ev50 = evaluateGenUiApp(spec, { capitalUsd: 5_000, rangePct: 50, horizonDays: 90, baseAprPct: 95, shockPct: 0 }, ctx);

    const bt15 = ev15.widgets.find(
      (w): w is EvaluatedHistoricalBacktestWidget => w.type === "historical-backtest",
    )!;
    const bt50 = ev50.widgets.find(
      (w): w is EvaluatedHistoricalBacktestWidget => w.type === "historical-backtest",
    )!;
    expect(bt15).toBeDefined();
    expect(bt50.inRangePct).toBeGreaterThanOrEqual(bt15.inRangePct);
    expect(ev50.computed.effAprPct).toBeLessThan(ev15.computed.effAprPct);
  });

  it("replays wallet-rebalance & DCA strategies with valid drawdowns", () => {
    const rebal = evaluateHistoricalBacktest(
      {
        type: "historical-backtest",
        title: "Wallet Rebal",
        strategy: "wallet-rebalance",
        symbol: "SOL",
        riskyBeforeUsd: 8_000,
        goldBeforeUsd: 500,
        stableBeforeUsd: 1_500,
        candles,
        goldCandles,
      },
      { rebalanceShiftPct: 45, goldSharePct: 40 },
    );
    expect(rebal.maxDrawdownPct).toBeGreaterThan(rebal.benchmarkMaxDrawdownPct);
    // Must stay scaled to the real $10,000 wallet (not shrunk to a $5,000 default!)
    expect(rebal.points[0].benchmarkUsd).toBeCloseTo(10_000, 1);
    expect(rebal.points[0].strategyUsd).toBeCloseTo(10_000, 1);

    const dca = evaluateHistoricalBacktest(
      {
        type: "historical-backtest",
        title: "DCA 90d",
        strategy: "dca",
        symbol: "SOL",
        candles,
      },
      { capitalUsd: 3_000 },
    );
    expect(dca.points).toHaveLength(90);
    expect(dca.maxDrawdownPct).toBeLessThanOrEqual(0);
  });
});

describe("Flagship 3: Real Wallet Surgery & Before -> After Rebalance", () => {
  const solPool = makePool();
  const sampleReport: WalletSurgeryReport = {
    address: "86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY",
    label: "toly.sol",
    source: "mainnet-rpc",
    rpcSource: "mainnet-beta",
    totalValueUsd: 42_500,
    riskyBeforeUsd: 36_000,
    goldBeforeUsd: 1_500,
    stableBeforeUsd: 5_000,
    riskySharePct: 84.71,
    tokenCount: 5,
    token2022Count: 1,
    redFlagCount: 2,
    topRiskSymbol: "SOL",
    topRiskSharePct: 70.59,
    maxExitSlippagePct: 2.35,
    auditedHoldings: [
      {
        mint: "So11111111111111111111111111111111111111112",
        symbol: "SOL",
        name: "Solana",
        amount: 375,
        valueUsd: 30_000,
        weightPct: 70.59,
        bucket: "risky",
        tokenProgram: "native-sol",
        hasPermanentDelegate: false,
        mintAuthorityActive: false,
        freezeAuthorityActive: false,
        transferFeeBps: 0,
        exitSlippagePct: 0.04,
        riskLevel: "warning",
        flagsVi: ["Tập trung rủi ro (71%)"],
        flagsEn: ["Concentration risk (71%)"],
      },
      {
        mint: "Token2022Mint11111111111111111111111111111",
        symbol: "PYTHX",
        name: "Token2022 Sample",
        amount: 12000,
        valueUsd: 6_000,
        weightPct: 14.12,
        bucket: "risky",
        tokenProgram: "token-2022",
        hasPermanentDelegate: true,
        mintAuthorityActive: false,
        freezeAuthorityActive: false,
        transferFeeBps: 50,
        exitSlippagePct: 2.35,
        riskLevel: "danger",
        flagsVi: ["Token-2022 PermanentDelegate", "Phí chuyển 0.50%"],
        flagsEn: ["Token-2022 PermanentDelegate", "TransferFee 0.50%"],
      },
      {
        mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
        symbol: "USDC",
        name: "USD Coin",
        amount: 5000,
        valueUsd: 5_000,
        weightPct: 11.76,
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
    solCandles90d: makeSampleCandles90d(),
    goldCandles90d: makeGoldCandles90d(),
    fetchedAt: new Date().toISOString(),
  };

  it("passes 5/5 AST Math Verifier and strictly increases drawdown saved as rebalance % rises", () => {
    const spec = buildWalletSurgerySpec({
      report: sampleReport,
      pool: solPool,
      isVi: true,
    });
    const audit = verifyGenUiSpecMath(spec, solPool);
    expect(audit.verified, audit.issues.join("; ")).toBe(true);
    expect(audit.checksPassed).toBe(5);

    const ctx = buildGenUiMarketContext(solPool);
    const ev0 = evaluateGenUiApp(spec, { rebalanceShiftPct: 0, goldSharePct: 40, shockPct: -30 }, ctx);
    const ev30 = evaluateGenUiApp(spec, { rebalanceShiftPct: 30, goldSharePct: 40, shockPct: -30 }, ctx);
    const ev60 = evaluateGenUiApp(spec, { rebalanceShiftPct: 60, goldSharePct: 40, shockPct: -30 }, ctx);

    expect(ev0.computed.crash30SavedUsd).toBeCloseTo(0, 2);
    expect(ev30.computed.crash30SavedUsd).toBeGreaterThan(ev0.computed.crash30SavedUsd);
    expect(ev60.computed.crash30SavedUsd).toBeGreaterThan(ev30.computed.crash30SavedUsd);
    expect(ev60.computed.shiftUsd).toBeGreaterThan(ev30.computed.shiftUsd);
  });

  it("also passes 5/5 AST Math Verifier cleanly for an untouched 100% USDC Demo wallet", () => {
    const demoReport: WalletSurgeryReport = {
      ...sampleReport,
      label: "Ví Demo $1K",
      source: "demo-wallet",
      totalValueUsd: 1_000,
      riskyBeforeUsd: 0,
      goldBeforeUsd: 0,
      stableBeforeUsd: 1_000,
      riskySharePct: 0,
      tokenCount: 1,
      token2022Count: 0,
      redFlagCount: 0,
      auditedHoldings: [sampleReport.auditedHoldings[2]],
    };
    const spec = buildWalletSurgerySpec({ report: demoReport, pool: solPool, isVi: true });
    const audit = verifyGenUiSpecMath(spec, solPool);
    expect(audit.verified, audit.issues.join("; ")).toBe(true);
    expect(audit.checksPassed).toBe(5);
  });

  it("enforces CLMM initial-inventory HODL benchmark (IL <= 0 at 0% fees), intraday wick overlap & synthetic fallback flag", () => {
    const startTs = 1_700_000_000;
    const flatWickCandles = Array.from({ length: 10 }, (_, idx) => ({
      t: startTs + idx * 86_400,
      d: `D${idx + 1}`,
      c: idx === 0 ? 100 : 100 * (1 + (idx % 2 === 0 ? 0.08 : -0.08)),
      h: 130, // intraday wick well above ±10% range
      l: 70, // intraday wick well below ±10% range
    }));

    // 1. At 0% pool fees, CLMM strategy value can NEVER exceed its own initial-inventory HODL benchmark (x0*p + y0)
    const zeroFeeBt = evaluateHistoricalBacktest(
      {
        type: "historical-backtest",
        title: "Zero-Fee CLMM Check",
        strategy: "clmm-lp",
        symbol: "SOL",
        baseAprVar: "baseAprPct",
        candles: flatWickCandles,
      },
      { capitalUsd: 5_000, rangePct: 10, baseAprPct: 0 },
    );
    for (const pt of zeroFeeBt.points) {
      expect(pt.strategyUsd).toBeLessThanOrEqual(pt.benchmarkUsd + 0.05);
    }
    // Intraday h=130 / l=70 wicks outside [90, 110] mean fraction in range < 100% even though closes are inside!
    expect(zeroFeeBt.inRangePct).toBeLessThan(100);

    // 2. Fallback OHLCV source propagates isSyntheticFallback: true
    const fallbackSpec = buildClmmLpVsHodlSpec({
      pool: solPool,
      capitalUsd: 5_000,
      rangePct: 15,
      horizonDays: 90,
      isVi: true,
      candles90d: flatWickCandles,
      ohlcvSource: "fallback",
    });
    const fallbackBtWidget = fallbackSpec.widgets.find(
      (w) => w.type === "historical-backtest",
    );
    expect(
      fallbackBtWidget?.type === "historical-backtest" && fallbackBtWidget.isSyntheticFallback,
    ).toBe(true);
  });

  it("Scenario 2 & 5: builds exact unleveraged asymmetric CLMM LP (-12% to +20%), Pa & Pb KPIs, 'So với Spot', 3-step Orca Stage 2, and hoists 90d backtest above shock table", () => {
    const solPool = makePool({ priceUsd: 100, estimatedBaseApr: 65 });
    const prompt =
      "Mô phỏng nạp $5,000 vào pool LP SOL/USDC khung bất đối xứng -12% đến +20% trong 30 ngày, so sánh với giữ Spot";
    const intentCtx = classifyPromptIntent(prompt, undefined, {
      priceBySymbol: { SOL: 100 },
    });

    const flatCandles: HistoricalCandlePoint[] = Array.from({ length: 30 }, (_, i) => ({
      t: 1_700_000_000_000 + i * 86_400_000,
      d: `2026-01-${String((i % 28) + 1).padStart(2, "0")}`,
      c: 100 + Math.sin(i / 4) * 8,
      h: 104 + Math.sin(i / 4) * 8,
      l: 96 + Math.sin(i / 4) * 8,
    }));

    const spec = buildClmmLpVsHodlSpec({
      pool: solPool,
      capitalUsd: 5_000,
      rangeMinPct: -12,
      rangeMaxPct: 20,
      horizonDays: 30,
      isVi: true,
      candles90d: flatCandles,
      ohlcvSource: "coingecko-pro",
    });

    // 1. Asymmetric sliders (-12% / +20%), zero leverage/Kamino
    expect(spec.inputs.map((i) => i.key)).toEqual([
      "capitalUsd",
      "lowerRangePct",
      "upperRangePct",
      "horizonDays",
      "baseAprPct",
      "shockPct",
    ]);
    expect(spec.inputs.find((i) => i.key === "lowerRangePct")?.defaultValue).toBe(12);
    expect(spec.inputs.find((i) => i.key === "upperRangePct")?.defaultValue).toBe(20);
    expect(spec.inputs.some((i) => /leverage|borrow|ltv|kamino/i.test(i.key))).toBe(false);

    // 2. Both Pa and Pb KPIs present + historical-backtest sits ABOVE scenario-table
    const kpiWidget = spec.widgets.find((w) => w.type === "kpi-grid");
    expect(kpiWidget?.type).toBe("kpi-grid");
    if (kpiWidget?.type === "kpi-grid") {
      expect(kpiWidget.items.some((it) => it.formula === "pa")).toBe(true);
      expect(kpiWidget.items.some((it) => it.formula === "pb")).toBe(true);
    }
    const btIdx = spec.widgets.findIndex((w) => w.type === "historical-backtest");
    const tableIdx = spec.widgets.findIndex((w) => w.type === "scenario-table");
    expect(btIdx).toBeGreaterThan(-1);
    expect(tableIdx).toBeGreaterThan(btIdx);

    // 3. VI shock matrix column says "So với Spot" (zero "vs Spot" / "Spot vs" leak)
    const tableWidget = spec.widgets[tableIdx];
    if (tableWidget?.type === "scenario-table") {
      expect(tableWidget.columns.some((c) => c.label === "So với Spot")).toBe(true);
      expect(tableWidget.columns.some((c) => /\bvs\b/i.test(c.label))).toBe(false);
    }

    // 4. Passes 5/5 AST Math Verifier AND 5/5 Semantic Fidelity
    const audit = verifyGenUiSpecMath(spec, solPool);
    expect(audit.verified, audit.issues.join("; ")).toBe(true);
    expect(audit.checksPassed).toBe(5);
    const fidelity = verifySpecSemanticFidelity(intentCtx, spec, solPool);
    expect(fidelity.status, fidelity.issues.join("; ")).toBe("exact");
    expect(fidelity.checksPassed).toBe(5);

    // 5. Explicit 3-step unleveraged Stage 2: Solana RPC -> Jupiter V3 prep swap -> Orca CLMM LP (zero Kamino)
    const flow = buildExecutionFlowFromGenUi({
      genUiNode: {
        id: "node_asym_lp",
        kind: "genui-app",
        title: "LP SOL/USDC",
        poolAddress: solPool.address,
        collapsed: false,
        expanded: true,
        params: { ...DEFAULT_NODE_PARAMS, capitalUsd: 5_000 },
        genUiApp: spec,
        genUiValues: { capitalUsd: 5_000, lowerRangePct: 12, upperRangePct: 20, horizonDays: 30 },
      },
      pool: solPool,
      isVi: true,
    });
    expect(flow.steps.map((s) => s.protocol)).toEqual(["solana-audit", "jupiter", "orca"]);
    const ctx = buildGenUiMarketContext(solPool);
    const ev = evaluateGenUiApp(spec, { shockPct: 0 }, ctx);
    expect(ev.computed.pa).toBeCloseTo(88, 2);
    expect(ev.computed.pb).toBeCloseTo(120, 2);
    expect(flow.steps[1].amountUsd).toBeCloseTo(ev.computed.baseEntryUsd, 0);
    expect(flow.steps[2].amountUsd).toBe(5_000);
    expect(flow.steps[2].lowerRangePct).toBe(12);
    expect(flow.steps[2].upperRangePct).toBe(20);

    // 6. attachHistoricalBacktestIfAvailable hoists an existing backtest placed below scenario-table
    const demotedSpec = {
      ...spec,
      widgets: [
        ...spec.widgets.filter((w) => w.type !== "historical-backtest"),
        spec.widgets[btIdx],
      ],
    };
    const hoisted = attachHistoricalBacktestIfAvailable(demotedSpec, undefined, solPool, true);
    const hoistedBtIdx = hoisted.widgets.findIndex((w) => w.type === "historical-backtest");
    const hoistedTableIdx = hoisted.widgets.findIndex((w) => w.type === "scenario-table");
    expect(hoistedBtIdx).toBeGreaterThan(-1);
    expect(hoistedBtIdx).toBeLessThan(hoistedTableIdx);
  });
});
