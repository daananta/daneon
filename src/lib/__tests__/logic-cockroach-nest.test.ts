import { describe, expect, it } from "vitest";
import {
  buildGenUiMarketContext,
  evaluateGenUiApp,
  parseAndNormalizeGenUiAppSpec,
  type GenUiAppSpec,
} from "@/lib/genui-engine";
import { verifyGenUiSpecMath } from "@/lib/harness/math-verifier";
import { localizeExecutionError } from "@/components/terminal/right-panel/helpers";
import { computePipelineDemoFundingCheck } from "@/lib/execution-flow";
import { evaluatePreTradeVerdict } from "@/lib/solana-onchain";
import {
  buildSafePoolPricesByMint,
  sanitizePositionPoolAddress,
} from "@/lib/paper-wallet";
import { compileStrategyIR, validateStrategyIR } from "@/lib/strategy-ir";
import type { SolanaPool } from "@/lib/types";
import type { GatheredEvidence, MultiPoolScanEvidence } from "@/lib/genui/types";

const SOL_MINT = "So11111111111111111111111111111111111111112";
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const PAXG_MINT = "5GgRAEmvN19bX8K31zT8dJ6y6o8bV8xH8g6M6s5u4w1r";
const JUP_MINT = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";

function makePool(overrides: Partial<SolanaPool> = {}): SolanaPool {
  return {
    address: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
    name: "SOL / USDC",
    baseSymbol: "SOL",
    quoteSymbol: "USDC",
    baseMint: SOL_MINT,
    quoteMint: USDC_MINT,
    dexId: "orca",
    dexName: "Orca",
    priceUsd: 60.25,
    priceChange24h: 1.5,
    volume24hUsd: 55_000_000,
    reserveUsd: 16_000_000,
    fdvUsd: 35_000_000_000,
    buys24h: 12_000,
    sells24h: 11_000,
    poolCreatedAt: "2023-01-01T00:00:00Z",
    feeTierBps: 25,
    estimatedBaseApr: 450,
    healthScore: 95,
    healthLabel: "Strong",
    isSolPaired: false,
    geckoTerminalUrl: "https://www.geckoterminal.com/solana/pools/test",
    jupiterSwapUrl: "https://jup.ag/swap/USDC-SOL",
    ...overrides,
  };
}

const SOL_POOL = makePool();
const PAXG_POOL = makePool({
  address: "PaxgPool11111111111111111111111111111111111",
  name: "PAXG / USDC",
  baseSymbol: "PAXG",
  baseMint: PAXG_MINT,
  priceUsd: 4700,
  estimatedBaseApr: 14,
});
const JUP_POOL = makePool({
  address: "JupPool111111111111111111111111111111111111",
  name: "JUP / USDC",
  baseSymbol: "JUP",
  baseMint: JUP_MINT,
  priceUsd: 0.85,
  estimatedBaseApr: 62,
});

const EVIDENCE: GatheredEvidence = {
  pools: [SOL_POOL, PAXG_POOL, JUP_POOL],
  primaryPool: SOL_POOL,
  risk: null,
  jupiter: null,
  volatility: null,
};

describe("Systemic logic regressions (StrategyIR + Live Infrastructure)", () => {
  it("distinguishes Kamino USDC supply from borrow in StrategyIR validator & compiler (hard-rejects borrow when leverageAllowed=false)", () => {
    // 1. Validator MUST reject any borrow leg when leverageAllowed === false
    const rejected = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 5_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -35, maxPct: 50 },
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [
        { id: "spot_sol", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 100 } },
        { id: "bad_borrow", kind: "borrow", protocol: "kamino", collateralLegId: "spot_sol", borrowAsset: "USDC", ltvPct: 40 },
      ],
    });
    expect(rejected.ok).toBe(false);
    expect(rejected.errors.some((e) => e.toLowerCase().includes("leverageallowed"))).toBe(true);

    // 2. Unleveraged Kamino USDC supply emits action: "supply", 0 borrow/LTV sliders, and exact interest
    const supplyIr = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 8_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 45,
      shockRange: { minPct: -35, maxPct: 50 },
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [
        { id: "lp_sol", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 10, upperPct: 20, funding: { source: "wallet", weightPct: 50 } },
        { id: "spot_jup", kind: "spot", asset: "JUP", stopLossPct: 15, takeProfitPct: 35, funding: { source: "wallet", weightPct: 30 } },
        { id: "supply_kamino", kind: "supply", protocol: "kamino", asset: "USDC", aprPct: 7, funding: { source: "wallet", weightPct: 20 } },
      ],
    }).ir!;
    const compiled = compileStrategyIR(supplyIr, EVIDENCE);
    const math = verifyGenUiSpecMath(compiled.spec, SOL_POOL);
    expect(math.verified, math.issues.join("; ")).toBe(true);
    expect(compiled.spec.inputs.some((i) => /ltv|borrow|leverage/i.test(i.key))).toBe(false);

    const kaminoStep = compiled.spec.executionSteps?.find((s) => s.protocol === "kamino");
    expect(kaminoStep?.action).toBe("supply");
    expect(compiled.spec.executionSteps?.some((s) => s.outputSymbol.toUpperCase() === "JUP")).toBe(true);

    const ctx = buildGenUiMarketContext(SOL_POOL);
    const eval0 = evaluateGenUiApp(compiled.spec, undefined, ctx);
    expect(eval0.formulaErrors).toEqual([]);
    expect(eval0.computed.supply_kamino_yield).toBeCloseTo(1600 * 0.07 * (45 / 365), 1);
  });

  it("enforces max-loss budget across ALL 3 strategies with zero ghost cbBTC", () => {
    const scan: MultiPoolScanEvidence = {
      primaryCrypto: {
        pool: SOL_POOL,
        category: "crypto-major",
        sigmaAnnualPct: 70,
        maxDrawdown90dPct: -34,
        smoothAprWidePct: 38,
        smoothAprMidPct: 62,
        smoothAprTightPct: 98,
      },
      secondaryCrypto: null,
      goldRwa: {
        pool: PAXG_POOL,
        category: "rwa-gold",
        sigmaAnnualPct: 14,
        maxDrawdown90dPct: -6,
        smoothAprWidePct: 9,
        smoothAprMidPct: 12,
        smoothAprTightPct: 18,
      },
      equityRwa: null,
      scannedCount: 10,
      filteredOutCount: 2,
      jupiterSlippagePct: 0.04,
      solCandles90d: [],
      goldCandles90d: [],
      ohlcvSource: "coingecko-pro",
    };
    const ir = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 12_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 14,
      shockRange: { minPct: -40, maxPct: 30 },
      maxLossUsd: 1_500,
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [
        { id: "lp", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 22, upperPct: 22, funding: { source: "wallet", weightPct: 50 } },
        { id: "res", kind: "reserve", asset: "USDC", funding: { source: "wallet", weightPct: 50 } },
      ],
    }).ir!;
    const spec = compileStrategyIR(ir, { ...EVIDENCE, multiPoolScan: scan }).spec;
    expect(JSON.stringify(spec)).not.toContain("cbBTC");
    const ev = evaluateGenUiApp(spec, undefined, buildGenUiMarketContext(SOL_POOL));
    expect(Math.abs(ev.computed.safeCrashLossUsd)).toBeLessThanOrEqual(1_500.5);
    expect(Math.abs(ev.computed.balCrashLossUsd)).toBeLessThanOrEqual(1_500.5);
    expect(Math.abs(ev.computed.aggCrashLossUsd)).toBeLessThanOrEqual(1_500.5);
  });

  it("prevents Demo balance flicker by sanitizing mismatched poolAddress & filtering suspicious pools", () => {
    const badPool = makePool({
      baseMint: PAXG_MINT,
      baseSymbol: "PAXG",
      address: "BadPool11111111111111111111111111111111111",
      priceUsd: 85,
      reserveUsd: 500,
      suspiciousFlags: ["spoofed-tvl"],
    });
    const safeMap = buildSafePoolPricesByMint([badPool, PAXG_POOL, SOL_POOL]);
    expect(safeMap[PAXG_MINT]).toBe(4700);
    expect(safeMap[SOL_MINT]).toBe(60.25);

    const poolsByAddress = new Map([SOL_POOL, PAXG_POOL].map((p) => [p.address, p]));
    expect(
      sanitizePositionPoolAddress(PAXG_MINT, SOL_POOL.address, poolsByAddress),
    ).toBeUndefined();
    expect(
      sanitizePositionPoolAddress(PAXG_MINT, PAXG_POOL.address, poolsByAddress),
    ).toBe(PAXG_POOL.address);
  });

  it("interpolates {{varKey}} templates in widget labels, titles, and messages", () => {
    const rawSpec = parseAndNormalizeGenUiAppSpec({
      version: "1.0",
      badge: "DCA 4 Nhịp",
      subtitle: "Phân bổ theo tỷ trọng",
      inputs: [
        { key: "totalBudgetUsd", label: "Tổng vốn", kind: "number", unit: "$", min: 500, max: 50000, step: 500, defaultValue: 4000 },
        { key: "w1Pct", label: "Nhịp 1", kind: "slider", unit: "%", min: 5, max: 50, step: 1, defaultValue: 15 },
      ],
      computed: [
        { key: "nhip1Usd", formula: "totalBudgetUsd * (w1Pct / 100)" },
      ],
      widgets: [
        {
          type: "kpi-grid",
          title: "Tổng quan ({{w1Pct}}% nhịp đầu)",
          items: [
            { label: "Nhịp 1 ({{w1Pct}}%)", subtitle: "Giải ngân {{w1Pct}}% vốn", formula: "nhip1Usd", format: "usd" },
          ],
        },
        {
          type: "breakdown",
          title: "Cơ cấu {{w1Pct}}%",
          items: [
            { label: "Nhịp 1 · {{w1Pct}}%", formula: "nhip1Usd", format: "usd" },
          ],
        },
        {
          type: "alert",
          severity: "info",
          title: "Kế hoạch {{w1Pct}}%",
          message: "Giải ngân {{w1Pct}}% ngay ở giá hiện tại.",
          conditionFormula: "1",
        },
      ],
    });
    expect(rawSpec).not.toBeNull();
    const evaluated = evaluateGenUiApp(rawSpec as GenUiAppSpec, undefined, buildGenUiMarketContext(SOL_POOL));
    const serialized = JSON.stringify(evaluated.widgets);
    expect(serialized).not.toContain("{{");
    expect(serialized).toContain("Nhịp 1 (15%)");
    expect(serialized).toContain("Giải ngân 15% vốn");
    expect(serialized).toContain("Cơ cấu 15%");
    expect(serialized).toContain("Giải ngân 15% ngay ở giá hiện tại.");
  });

  it("localizes raw AbortError and transient 502 messages without leaking English internals", () => {
    expect(localizeExecutionError("This operation was aborted", true)).toContain("RPC Solana");
    expect(localizeExecutionError("This operation was aborted", true)).not.toContain("aborted");
    expect(localizeExecutionError("HTTP 502 Bad Gateway", false)).toContain("retry");
    expect(localizeExecutionError("InsufficientFunds (0x1)", true)).toBe("InsufficientFunds (0x1)");
  });

  it("blocks underfunded Demo non-USDC SOL stake pipelines and treats native jitoSOL LST accurately", () => {
    const funding = computePipelineDemoFundingCheck(
      [
        {
          step: {
            id: "step_stake",
            stepNumber: 2,
            protocol: "jito",
            actionKind: "stake",
            titleVi: "Stake 97 SOL",
            titleEn: "Stake 97 SOL",
            subtitleVi: "Stake SOL -> jitoSOL",
            subtitleEn: "Stake SOL -> jitoSOL",
            inputSymbol: "SOL",
            outputSymbol: "jitoSOL",
            inputMint: SOL_MINT,
            outputMint: "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn",
            amountUsd: 6013,
            tokenAmountUi: 97,
            tokenAmountUnit: "SOL",
            fundingSource: "wallet",
            deepLinkUrl: "https://www.jito.network/staking/",
            deepLinkLabel: "Jito",
          },
          live: {
            active: true,
            amountUsd: 6013,
            tokenAmountUi: 97,
            tokenAmountUnit: "SOL",
          },
        },
      ],
      {
        usdcBalance: 925.06,
        positions: {
          [SOL_MINT]: {
            mint: SOL_MINT,
            symbol: "SOL",
            decimals: 9,
            amount: 1.2101,
            avgEntryPriceUsd: 61.98,
            costBasisUsd: 75.0,
            lastPriceUsd: 61.99,
            updatedAt: "2026-12-09T12:00:00Z",
            poolAddress: SOL_POOL.address,
          },
        },
      },
      61.99,
    );
    expect(funding.hasShortfall).toBe(true);
    expect(funding.shortfallUsd).toBeGreaterThan(5000);
    expect(funding.tokenShortfalls.length).toBe(1);
    expect(funding.tokenShortfalls[0].symbol).toBe("SOL");

    const jitoVerdict = evaluatePreTradeVerdict({
      baseMint: "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn",
      baseSymbol: "jitoSOL",
      isToken2022: false,
      mintAuthorityActive: true,
      freezeAuthorityActive: false,
      hasPermanentDelegate: false,
      hasTransferHook: false,
      transferFeeBps: 0,
      defaultAccountStateFrozen: false,
      hasMintCloseAuthority: false,
      hasConfigurableTransferFeeAuthority: false,
      top10Pct: 24,
      tvlUsd: null,
      volume24hUsd: 25_000_000,
      txns24h: 12_000,
      jupiterImpactPct: 0.03,
      isHoneypot: false,
      noSellLiquidity: false,
      tradeAmountUsd: 2400,
      stopLossPct: 20,
    });
    expect(jitoVerdict.level).toBe("safe");
    const mintCheck = jitoVerdict.checks.find((c) => c.id === "mint");
    expect(mintCheck?.status).toBe("pass");
    expect(mintCheck?.detailVi).toContain("Stake Pool PDA");
    expect(mintCheck?.detailVi).not.toContain("cầu nối");
  });
});
