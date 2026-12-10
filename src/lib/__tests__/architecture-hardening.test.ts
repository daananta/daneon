import { describe, expect, it } from "vitest";
import { detectInstantCommandFromNaturalPrompt } from "@/lib/commands";
import { computeLpPairingBreakdown } from "@/lib/execution-flow";
import {
  buildGenUiMarketContext,
  evaluateGenUiApp,
  evaluateSafeFormula,
  parseAndNormalizeGenUiAppSpec,
} from "@/lib/genui-engine";
import { buildComposableDeFiChainSpec } from "@/lib/genui/composable-chain";
import {
  tryApplyLocalGenUiPatch,
  type PinnedGenUiTarget,
} from "@/lib/genui/element-patch";
import { classifyPromptIntent } from "@/lib/genui/intent";
import { buildClmmLpVsHodlSpec, buildMultiPoolLossBudgetSpec } from "@/lib/genui/presets";
import { verifyGenUiSpecMath } from "@/lib/harness/math-verifier";
import { verifySpecSemanticFidelity } from "@/lib/harness/semantic-fidelity";
import {
  clearHarnessSessionsForTest,
  getOrCreateHarnessSession,
  getSessionSummaryPrompt,
  hashClientKey,
  MAX_SESSIONS_PER_CLIENT,
  recordSessionCalculation,
} from "@/lib/harness/session-store";
import { executePaperAssetSwap, type PaperWalletState } from "@/lib/paper-wallet";
import type { MultiPoolScanEvidence } from "@/lib/genui/types";
import type { SolanaPool } from "@/lib/types";

const SOL_MINT = "So11111111111111111111111111111111111111112";
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const JITOSOL_MINT = "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn";
const PAXG_MINT = "5GgRAEmvN19bX8K31zT8dJ6y6o8bV8xH8g6M6s5u4w1r";

const SOL_POOL: SolanaPool = {
  address: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
  name: "SOL / USDC",
  baseSymbol: "SOL",
  quoteSymbol: "USDC",
  baseMint: SOL_MINT,
  quoteMint: USDC_MINT,
  dexId: "raydium",
  dexName: "Raydium",
  priceUsd: 61.9,
  priceChange24h: 1.1,
  volume24hUsd: 68_000_000,
  reserveUsd: 14_500_000,
  fdvUsd: 35_000_000_000,
  buys24h: 12_000,
  sells24h: 11_500,
  poolCreatedAt: "2023-01-01T00:00:00Z",
  feeTierBps: 4,
  estimatedBaseApr: 450,
  healthScore: 95,
  healthLabel: "Strong",
  isSolPaired: false,
  geckoTerminalUrl: "https://www.geckoterminal.com/solana/pools/test",
  jupiterSwapUrl: "https://jup.ag/swap/USDC-SOL",
};

const PAXG_POOL: SolanaPool = {
  ...SOL_POOL,
  address: "H8P7k3e6M1c5D9v2R4f6N8q1T3w5Y7z9B2d4F6h8J1k3",
  name: "PAXG / USDC",
  baseSymbol: "PAXG",
  baseMint: PAXG_MINT,
  priceUsd: 4700,
  volume24hUsd: 98_000,
  reserveUsd: 420_000,
  estimatedBaseApr: 18,
};

describe("Architecture & blind-stress-test hardening regressions", () => {
  it("H1: isolates sessionId across clients and enforces per-client cap without evicting other clients", () => {
    clearHarnessSessionsForTest();
    const clientA = hashClientKey("203.0.113.10");
    const clientB = hashClientKey("198.51.100.20");

    const sessA = getOrCreateHarnessSession("shared-id-1", Date.now(), clientA);
    recordSessionCalculation(
      "shared-id-1",
      "quant",
      "secret strategy A",
      { capitalUsd: 12000 },
      Date.now(),
      clientA,
    );

    const sessB = getOrCreateHarnessSession("shared-id-1", Date.now(), clientB);
    expect(getSessionSummaryPrompt(sessB)).not.toContain("secret strategy A");
    expect(getSessionSummaryPrompt(sessA)).toContain("secret strategy A");

    // Client B flooding > MAX_SESSIONS_PER_CLIENT sessions must not evict Client A's session
    for (let i = 0; i < MAX_SESSIONS_PER_CLIENT + 5; i += 1) {
      getOrCreateHarnessSession(`flood-${i}`, Date.now(), clientB);
    }
    const sessAAfterFlood = getOrCreateHarnessSession("shared-id-1", Date.now(), clientA);
    expect(getSessionSummaryPrompt(sessAAfterFlood)).toContain("secret strategy A");
  });

  it("H2 & H3: preserves historical-backtest metadata across normalizeWidget and supports scientific notation in AST", () => {
    // Scientific notation support
    const sci = evaluateSafeFormula("1.2e-5 * 1000000 + 2.5e2", {});
    expect(sci.ok).toBe(true);
    expect(sci.value).toBeCloseTo(262, 6);

    // Oversized formula rejected cleanly
    const huge = evaluateSafeFormula("1+".repeat(300) + "1", {});
    expect(huge.ok).toBe(false);

    // Round-trip historical-backtest metadata preservation
    const longSource = "CoinGecko Pro 90d Daily OHLCV (SOL/USDC Orca Whirlpool · verified 2026-12-10)";
    const normalized = parseAndNormalizeGenUiAppSpec({
      version: "1.0",
      badge: "Backtest Round-Trip",
      subtitle: "Preserve synthetic & rebalance metadata",
      inputs: [
        { key: "capitalUsd", label: "Vốn", kind: "number", unit: "$", min: 500, max: 50000, step: 500, defaultValue: 5000 },
      ],
      widgets: [
        {
          type: "historical-backtest",
          title: "Backtest 90d",
          strategy: "wallet-rebalance",
          source: longSource,
          isSyntheticFallback: true,
          defaultRangePct: 18,
          rebalanceDirection: "derisk-to-defense",
          capitalVar: "capitalUsd",
          candles: Array.from({ length: 14 }, (_, i) => ({
            t: 1760000000 + i * 86400,
            d: `D${i + 1}`,
            c: 60 + i * 0.2,
            h: 61 + i * 0.2,
            l: 59 + i * 0.2,
          })),
        },
      ],
    });
    expect(normalized).not.toBeNull();
    const bt = normalized!.widgets[0];
    expect(bt.type).toBe("historical-backtest");
    if (bt.type === "historical-backtest") {
      expect(bt.isSyntheticFallback).toBe(true);
      expect(bt.defaultRangePct).toBe(18);
      expect(bt.rebalanceDirection).toBe("derisk-to-defense");
      expect(bt.source).toBe(longSource);
    }
  });

  it("H4 & Step 4 residual: settles atomic paper asset swaps (Jito unstake) and labels SOL idle accurately", () => {
    const startWallet: PaperWalletState = {
      usdcBalance: 500,
      depositedUsdc: 1000,
      cumulativeRealizedPnlUsd: 0,
      createdAt: "2026-12-10T00:00:00Z",
      positions: {
        [JITOSOL_MINT]: {
          mint: JITOSOL_MINT,
          symbol: "jitoSOL",
          decimals: 9,
          amount: 5,
          avgEntryPriceUsd: 70,
          costBasisUsd: 350,
          lastPriceUsd: 72,
          poolAddress: SOL_POOL.address,
          updatedAt: "2026-12-10T00:00:00Z",
        },
      },
      trades: [],
    };
    const swapped = executePaperAssetSwap(startWallet, {
      fromMint: JITOSOL_MINT,
      fromSymbol: "jitoSOL",
      fromAmount: 5,
      toMint: SOL_MINT,
      toSymbol: "SOL",
      toDecimals: 9,
      toAmount: 5.8,
      toPoolAddress: SOL_POOL.address,
      notionalUsd: 360,
      priceImpactPct: 0.02,
      routeLabels: ["Jito Unstake"],
    });
    expect(swapped.ok).toBe(true);
    if (swapped.ok) {
      expect(swapped.state.positions[JITOSOL_MINT]).toBeUndefined();
      expect(swapped.state.positions[SOL_MINT]?.amount).toBeCloseTo(5.8, 4);
      // Preserves cost basis without spurious taxable USDC realized PnL
      expect(swapped.state.positions[SOL_MINT]?.costBasisUsd).toBeCloseTo(350, 2);
      expect(swapped.state.cumulativeRealizedPnlUsd ?? 0).toBe(0);
    }

    // Step 4 residual math: ±12% LP with 50% swap ($541.67 SOL / $541.67 USDC) has ~$60 SOL idle (NOT USDC!)
    const pairing = computeLpPairingBreakdown({
      lpPrincipalUsd: 1023.61,
      swappedBaseUsd: 541.67,
      totalBudgetUsd: 1083.34,
      baseSymbol: "SOL",
      quoteSymbol: "USDC",
      lowerRangePct: 12,
      upperRangePct: 12,
    });
    expect(pairing.usedBaseUsd).toBeCloseTo(481.94, 0);
    expect(pairing.usedQuoteUsd).toBeCloseTo(541.67, 0);
    expect(pairing.residualBaseUsd).toBeCloseTo(59.73, 0);
    expect(pairing.residualQuoteUsd).toBeLessThan(1);
  });

  it("Blind Test #1 & #2 + 0ms shock-row patch: routes 60/40 hybrid chain & -45% defensive budget accurately", () => {
    // Blind Test #2 must NEVER be hijacked client-side into /compare
    const prompt2 =
      "Tôi đang giữ $12,000 toàn bộ bằng SOL, sợ thị trường sập -45% trong 2 tuần tới. Đề xuất kế hoạch phòng vệ chuyển một phần sang vàng PAXG và gửi USDC lấy lãi để lỗ tối đa không quá $1,800, kèm so sánh với giữ nguyên 100% SOL và các bước thực thi.";
    expect(detectInstantCommandFromNaturalPrompt(prompt2)).toBeNull();

    const intent2 = classifyPromptIntent(prompt2);
    expect(intent2.primaryIntent).toBe("multi-pool-loss-budget");
    expect(intent2.params.horizonDays).toBe(14);
    expect(intent2.params.capital.maxLossUsd).toBe(1800);

    const scan: MultiPoolScanEvidence = {
      primaryCrypto: {
        pool: SOL_POOL,
        category: "crypto-major",
        sigmaAnnualPct: 68,
        maxDrawdown90dPct: -34,
        smoothAprWidePct: 42,
        smoothAprMidPct: 68,
        smoothAprTightPct: 105,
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
      solCandles90d: Array.from({ length: 20 }, (_, i) => ({
        t: 1760000000 + i * 86400,
        d: `D${i + 1}`,
        c: 62,
        h: 64,
        l: 60,
      })),
      goldCandles90d: Array.from({ length: 20 }, (_, i) => ({
        t: 1760000000 + i * 86400,
        c: 4700,
      })),
      ohlcvSource: "coingecko-pro",
    };
    const defSpec = buildMultiPoolLossBudgetSpec({
      scan,
      capitalUsd: 12000,
      maxLossUsd: 1800,
      horizonDays: 14,
      crashShockPct: -45,
      isVi: true,
    });
    const defEval = evaluateGenUiApp(defSpec, undefined, buildGenUiMarketContext(SOL_POOL));
    expect(Math.abs(defEval.computed.safeCrashLossUsd)).toBeLessThanOrEqual(1800.01);
    expect(Math.abs(defEval.computed.balCrashLossUsd)).toBeLessThanOrEqual(1800.01);
    expect(Math.abs(defEval.computed.aggCrashLossUsd)).toBeLessThanOrEqual(1800.01);

    // Blind Test #1: 50 SOL hybrid 60% Jito+Kamino @ 35% LTV + 40% Raydium ±12% LP
    const prompt1 =
      "I have 50 SOL. Stake 60% on Jito (7.5% APY), borrow USDC on Kamino at 35% LTV (8.5% borrow APR) against that jitoSOL, and keep the other 40% SOL in a ±12% Raydium SOL/USDC LP for 30 days. Compute Kamino liquidation price, 30-day net profit, -40% to +50% price shock table, and build the execution steps.";
    const intent1 = classifyPromptIntent(prompt1, undefined, {
      locale: "en",
      priceBySymbol: { SOL: 61.9 },
    });
    const chain = buildComposableDeFiChainSpec({
      intentCtx: intent1,
      pool: SOL_POOL,
      isVi: false,
    });
    expect(chain).not.toBeNull();
    const math1 = verifyGenUiSpecMath(chain!.spec, SOL_POOL);
    expect(math1.verified, math1.issues.join("; ")).toBe(true);
    const sem1 = verifySpecSemanticFidelity(intent1, chain!.spec, SOL_POOL);
    expect(sem1.status, sem1.issues.join("; ")).toBe("exact");

    const eval1 = evaluateGenUiApp(chain!.spec, undefined, buildGenUiMarketContext(SOL_POOL));
    expect(eval1.computed.stakedSolQty).toBeCloseTo(30, 1);
    expect(eval1.computed.directSolQty).toBeCloseTo(20, 1);
    expect(eval1.computed.borrowUsd).toBeCloseTo(30 * 61.9 * 0.35, 1);

    // 0ms local patch for "thêm dòng sốc -55%"
    const clmmSpec = buildClmmLpVsHodlSpec({
      pool: SOL_POOL,
      capitalUsd: 5000,
      rangePct: 15,
      horizonDays: 30,
      isVi: true,
    });
    const tableIdx = clmmSpec.widgets.findIndex((w) => w.type === "scenario-table");
    const target: PinnedGenUiTarget = {
      id: `widget:${tableIdx}`,
      kind: "scenario-table",
      widgetIndex: tableIdx,
      label: "Sốc giá SOL",
      shortTypeLabel: "Bảng sốc giá",
      contextSnippet: "{}",
    };
    const patched = tryApplyLocalGenUiPatch(clmmSpec, target, "thêm dòng sốc -55%", SOL_POOL, true);
    expect(patched.applied).toBe(true);
  });
});
