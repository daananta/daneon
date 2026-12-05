import { describe, expect, it } from "vitest";
import { buildGenUiMarketContext, evaluateGenUiApp } from "@/lib/genui-engine";
import { materializeActionPlan } from "@/lib/genui/materialize";
import { buildQuickVerdictGenUiSpec, resolveNodeGenUiApp } from "@/lib/genui/presets";
import type { GatheredEvidence } from "@/lib/genui/types";
import { verifyGenUiSpecMath } from "@/lib/harness/math-verifier";
import {
  SOL_MINT,
  TOKEN_PROGRAM_ID,
  USDC_MINT,
  evaluatePreTradeVerdict,
  evaluateUnifiedSolanaRisk,
  parseCoinGeckoAuthorityFlag,
  type SolanaMintOnChainIntel,
} from "@/lib/solana-onchain";
import type { SolanaPool, TokenSafetyIntel } from "@/lib/types";

const FAKE_USDT_POOL: SolanaPool = {
  address: "pool_fake_usdt_rug",
  name: "USDT / USDT",
  baseSymbol: "USDT",
  quoteSymbol: "USDT",
  baseMint: "FakeUsdtRugMint1111111111111111111111111111",
  quoteMint: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
  dexId: "raydium",
  dexName: "Raydium",
  priceUsd: 1.0,
  priceChange24h: 0.1,
  volume24hUsd: 2_500_000,
  reserveUsd: 24_640_000,
  fdvUsd: 100_000_000,
  buys24h: 120,
  sells24h: 10,
  poolCreatedAt: "2025-01-01T00:00:00Z",
  feeTierBps: 25,
  estimatedBaseApr: 12,
  healthScore: 78,
  healthLabel: "Strong",
  isSolPaired: false,
  geckoTerminalUrl: "https://www.geckoterminal.com/solana/pools/pool_fake_usdt_rug",
  jupiterSwapUrl: "https://jup.ag/swap/USDC-USDT",
};

function makeRugOnChainIntel(): SolanaMintOnChainIntel {
  return {
    mint: FAKE_USDT_POOL.baseMint,
    ok: true,
    rpcStatus: "ok",
    tokenProgram: "spl-token",
    programOwner: TOKEN_PROGRAM_ID,
    decimals: 6,
    rawSupply: "100000000000000",
    supplyUi: 100_000_000,
    isInitialized: true,
    mintAuthority: null,
    freezeAuthority: null,
    extensions: {
      permanentDelegate: null,
      transferFeeConfig: null,
      transferHook: null,
      mintCloseAuthority: null,
      confidentialTransferMint: null,
      defaultAccountState: null,
      pausableConfig: null,
      scaledUiAmountMultiplier: null,
      extensionNames: [],
    },
    permanentDelegate: null,
    transferFeeBasisPoints: null,
    transferFeeBps: null,
    maximumFee: null,
    transferHook: null,
    mintCloseAuthority: null,
    top5SupplyPct: 98.1,
    top10SupplyPct: 99.5,
    largestAccounts: [],
    largestAccountsStatus: "ok",
    slot: 477_700_000,
    rpcHost: "api.mainnet-beta.solana.com",
    error: null,
    fetchedAt: "2026-12-05T10:00:00Z",
  };
}

function makeRugCoinGeckoSafety(): TokenSafetyIntel {
  return {
    mint: FAKE_USDT_POOL.baseMint,
    poolAddress: FAKE_USDT_POOL.address,
    symbol: "USDT",
    name: "Fake USDT",
    imageUrl: null,
    gtScore: 62,
    gtVerified: false,
    isHoneypot: false,
    mintAuthority: "no",
    freezeAuthority: "no",
    holdersCount: 412,
    top10HolderPct: 99.5,
    categories: [],
    recentTrades: [],
    whaleTradesCount: 2,
    anomalousTradesCount: 0,
    buyVolumeSharePct: 80,
    verdict: "Caution",
    verdictReasons: [],
    source: "coingecko-pro",
  };
}

function makeRugEvidence(): GatheredEvidence {
  const onChain = makeRugOnChainIntel();
  const coingecko = makeRugCoinGeckoSafety();
  const unified = evaluateUnifiedSolanaRisk(onChain, coingecko, {
    jupiterImpactPct: 99.99,
  });
  return {
    pools: [FAKE_USDT_POOL],
    primaryPool: FAKE_USDT_POOL,
    risk: {
      mint: FAKE_USDT_POOL.baseMint,
      poolAddress: FAKE_USDT_POOL.address,
      symbol: "USDT",
      coingecko,
      onChain,
      unified,
      effectiveTop10Pct: 99.5,
    },
    jupiter: {
      quote: {
        inputMint: USDC_MINT,
        outputMint: FAKE_USDT_POOL.baseMint,
        inAmount: "2000000000",
        outAmount: "200000",
        inAmountUi: 2000,
        outAmountUi: 0.2,
        outputDecimals: 6,
        amountUsd: 2000,
        swapUsdValue: 2000,
        effectivePriceUsd: 10_000,
        priceImpactPct: 99.99,
        jupiterPriceImpactPct: 99.99,
        singlePoolImpactPct: 0.25,
        slippageSavingsPct: -99.74,
        slippageSavingsUsd: -1994.8,
        slippageBps: 50,
        routePlan: [],
        dexLabels: ["Raydium"],
        verdict: "Thin Global Liquidity",
        verdictDetail: "Extreme 99.99% impact",
        source: "jupiter-live",
        contextSlot: 477_700_000,
        timeTakenMs: 120,
      },
      comparisonCurve: [],
      fetchedAt: "2026-12-05T10:00:00Z",
      recommendedSplits: 10,
    },
    volatility: null,
  };
}

describe("evaluatePreTradeVerdict 5-criteria truth engine", () => {
  it("flags fake/rug USDT/USDT (Top-10 99.5%, Jupiter slippage 99.99%) as DANGER with score <= 25 and ~$2,000 max loss", () => {
    // SPL rug with revoked mint/freeze + clean SPL + critical fails on Top-10 (99.5%) & Slippage (99.99%)
    const splRug = evaluatePreTradeVerdict({
      baseMint: FAKE_USDT_POOL.baseMint,
      mintAuthorityActive: false,
      freezeAuthorityActive: false,
      isToken2022: false,
      hasPermanentDelegate: false,
      transferFeeBps: 0,
      top10Pct: 99.5,
      tvlUsd: 24_640_000,
      jupiterImpactPct: 99.99,
      tradeAmountUsd: 2_000,
    });

    expect(splRug.level).toBe("danger");
    expect(splRug.score).toBeLessThanOrEqual(25);
    expect(splRug.totalCount).toBe(5);
    expect(splRug.passedCount).toBe(3);
    expect(splRug.failedCount).toBe(2);
    expect(splRug.maxLossUsd).toBeGreaterThanOrEqual(1_990);
    expect(splRug.effectiveSlippagePct).toBeCloseTo(99.99, 2);
    expect(splRug.checks.find((c) => c.id === "top10")?.critical).toBe(true);
    expect(splRug.checks.find((c) => c.id === "slippage_tvl")?.critical).toBe(true);

    // Token-2022 PermanentDelegate (or active freeze) rug hits 2 passed / 3 failed and stays capped <= 25
    const t2022Rug = evaluatePreTradeVerdict({
      baseMint: FAKE_USDT_POOL.baseMint,
      mintAuthorityActive: false,
      freezeAuthorityActive: false,
      isToken2022: true,
      hasPermanentDelegate: true,
      transferFeeBps: 0,
      top10Pct: 99.5,
      tvlUsd: 24_640_000,
      jupiterImpactPct: 99.99,
      tradeAmountUsd: 2_000,
    });

    expect(t2022Rug.level).toBe("danger");
    expect(t2022Rug.score).toBeLessThanOrEqual(25);
    expect(t2022Rug.passedCount).toBe(2);
    expect(t2022Rug.failedCount).toBe(3);
    expect(t2022Rug.maxLossUsd).toBeGreaterThanOrEqual(1_990);

    // evaluateUnifiedSolanaRisk also caps rug score <= 25 ("High Risk")
    const unified = evaluateUnifiedSolanaRisk(makeRugOnChainIntel(), makeRugCoinGeckoSafety(), {
      jupiterImpactPct: 99.99,
    });
    expect(unified.riskScore).toBeLessThanOrEqual(25);
    expect(unified.verdict).toBe("High Risk");
  });

  it("scores clean native SOL/USDC (even with 59.2% wSOL DeFi vault Top-10) as SAFE 100/100 with 5/5 passed", () => {
    const cleanSol = evaluatePreTradeVerdict({
      baseMint: SOL_MINT,
      baseSymbol: "SOL",
      mintAuthorityActive: null,
      freezeAuthorityActive: null,
      isToken2022: false,
      hasPermanentDelegate: false,
      transferFeeBps: 0,
      top10Pct: 59.2,
      tvlUsd: 13_800_000,
      jupiterImpactPct: 0.02,
      tradeAmountUsd: 2_000,
    });

    expect(cleanSol.level).toBe("safe");
    expect(cleanSol.score).toBe(100);
    expect(cleanSol.passedCount).toBe(5);
    expect(cleanSol.warnCount).toBe(0);
    expect(cleanSol.failedCount).toBe(0);
    expect(cleanSol.totalCount).toBe(5);
    expect(cleanSol.maxLossUsd).toBeCloseTo(400.32, 1);
    const top10Check = cleanSol.checks.find((c) => c.id === "top10");
    expect(top10Check?.status).toBe("pass");
    expect(top10Check?.detailEn).toContain("59.2%");
  });

  it("caps homograph ՍЅᎠТ/ՍЅᎠТ and fake non-canonical PAXG to DANGER <= 15", () => {
    const homographUsdt = evaluatePreTradeVerdict({
      baseMint: "FakeHomographUsdtMint1111111111111111111111",
      baseSymbol: "ՍЅᎠТ",
      mintAuthorityActive: false,
      freezeAuthorityActive: false,
      isToken2022: false,
      hasPermanentDelegate: false,
      transferFeeBps: 0,
      top10Pct: 99.5,
      tvlUsd: 24_640_000,
      jupiterImpactPct: 99.99,
      tradeAmountUsd: 2_000,
    });

    expect(homographUsdt.level).toBe("danger");
    expect(homographUsdt.score).toBeLessThanOrEqual(15);
    expect(homographUsdt.failedCount).toBeGreaterThanOrEqual(3);
    expect(homographUsdt.maxLossUsd).toBeGreaterThanOrEqual(1_990);

    const fakePaxg = evaluatePreTradeVerdict({
      baseMint: "FakePaxgMint1111111111111111111111111111111",
      baseSymbol: "PAXG",
      mintAuthorityActive: false,
      freezeAuthorityActive: false,
      isToken2022: false,
      hasPermanentDelegate: false,
      transferFeeBps: 0,
      top10Pct: 20,
      tvlUsd: 2_560_000_000,
      jupiterImpactPct: 0.1,
      tradeAmountUsd: 1_000,
    });

    expect(fakePaxg.level).toBe("danger");
    expect(fakePaxg.score).toBeLessThanOrEqual(15);
    expect(fakePaxg.failedCount).toBeGreaterThanOrEqual(1);
    expect(fakePaxg.checks.find((c) => c.id === "token2022")?.status).toBe("fail");
  });

  it("keeps regulated RWA NVDAx PermanentDelegate as DANGER <= 25 with RWA compliance context and separate warnCount vs failedCount", () => {
    const nvdax = evaluatePreTradeVerdict({
      baseMint: "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh",
      baseSymbol: "NVDAx",
      mintAuthorityActive: true,
      freezeAuthorityActive: true,
      isToken2022: true,
      hasPermanentDelegate: true,
      transferFeeBps: 0,
      top10Pct: 64.3,
      tvlUsd: 4_200_000,
      jupiterImpactPct: 0.15,
      tradeAmountUsd: 1_000,
    });

    expect(nvdax.level).toBe("danger");
    expect(nvdax.score).toBeLessThanOrEqual(25);
    expect(nvdax.passedCount).toBe(1);
    expect(nvdax.warnCount).toBe(1);
    expect(nvdax.failedCount).toBe(3);
    expect(nvdax.totalCount).toBe(5);
    const t2022 = nvdax.checks.find((c) => c.id === "token2022");
    expect(t2022?.status).toBe("fail");
    expect(t2022?.critical).toBe(true);
    expect(t2022?.detailVi).toContain("RWA");
    expect(t2022?.detailEn).toContain("Regulated RWA");
  });

  it("parses CoinGecko authority flags without treating 'no' or 'false' as active", () => {
    expect(parseCoinGeckoAuthorityFlag("no")).toBe(false);
    expect(parseCoinGeckoAuthorityFlag("FALSE")).toBe(false);
    expect(parseCoinGeckoAuthorityFlag("revoked")).toBe(false);
    expect(parseCoinGeckoAuthorityFlag("none")).toBe(false);
    expect(parseCoinGeckoAuthorityFlag("disabled")).toBe(false);
    expect(parseCoinGeckoAuthorityFlag("null")).toBe(false);
    expect(parseCoinGeckoAuthorityFlag("yes")).toBe(true);
    expect(
      parseCoinGeckoAuthorityFlag("9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM"),
    ).toBe(true);
    expect(parseCoinGeckoAuthorityFlag(null)).toBeNull();
    expect(parseCoinGeckoAuthorityFlag(undefined)).toBeNull();
    expect(parseCoinGeckoAuthorityFlag("   ")).toBeNull();
  });

  it("builds a 5/5 verified DANGER Quick Verdict Micro-App on rug USDT/USDT with >= $1,900 slippage cost (never $4.39) and no gauge", () => {
    const rugEvidence = makeRugEvidence();
    const spec = buildQuickVerdictGenUiSpec({
      pool: FAKE_USDT_POOL,
      evidence: rugEvidence,
      capitalUsd: 2_000,
      isVi: true,
    });

    const audit = verifyGenUiSpecMath(spec, FAKE_USDT_POOL);
    expect(audit.verified, `Issues: ${audit.issues.join("; ")}`).toBe(true);
    expect(audit.checksPassed).toBe(5);
    expect(audit.checksTotal).toBe(5);

    // Ultra-clean 4-widget layout: 1 alert (danger only) + 1 kpi-grid (4 items) + 1 chart + 1 scenario-table, ZERO gauge
    expect(spec.widgets.some((w) => w.type === "gauge")).toBe(false);
    const alerts = spec.widgets.filter((w) => w.type === "alert");
    expect(alerts).toHaveLength(1);
    expect(alerts[0].type === "alert" && alerts[0].severity).toBe("danger");
    expect(spec.widgets.some((w) => w.type === "chart")).toBe(true);
    expect(spec.widgets.some((w) => w.type === "scenario-table")).toBe(true);

    const evaluated = evaluateGenUiApp(spec, undefined, buildGenUiMarketContext(FAKE_USDT_POOL));
    expect(evaluated.formulaErrors).toEqual([]);
    expect(evaluated.computed.slippageCostUsd).toBeGreaterThanOrEqual(1_900);
    expect(evaluated.computed.slippageCostUsd).toBeCloseTo(1_999.8, 1);
    expect(evaluated.computed.maxLossUsd).toBeLessThanOrEqual(-1_990);

    // Truth guard overrides a hallucinated "safe / $4.39 slippage" LLM spec on the same rug evidence
    const hallucinatedSafeSpec = {
      ...spec,
      computed: spec.computed?.map((c) =>
        c.key === "slippageCostUsd" ? { ...c, formula: "entryUsd * 0.0022" } : c,
      ),
      widgets: [
        {
          type: "alert" as const,
          conditionFormula: "entryUsd > 0",
          severity: "ok" as const,
          title: "🟢 AN TOÀN · 78/100",
          message: "Looks fine",
        },
        ...spec.widgets.filter((w) => w.type !== "alert"),
      ],
    };

    const guarded = resolveNodeGenUiApp(
      { kind: "genui-app", title: "Verdict", genUiApp: hallucinatedSafeSpec },
      "Vào $2k con này an toàn không?",
      FAKE_USDT_POOL,
      false,
      rugEvidence,
    )!;
    const guardedAlert = guarded.widgets.find((w) => w.type === "alert");
    expect(guardedAlert?.type === "alert" && guardedAlert.severity).toBe("danger");
    const guardedEval = evaluateGenUiApp(guarded, undefined, buildGenUiMarketContext(FAKE_USDT_POOL));
    expect(guardedEval.computed.slippageCostUsd).toBeGreaterThanOrEqual(1_900);

    // materializeActionPlan attaches structured verdictChecklist and keeps reply concise
    const materialized = materializeActionPlan({
      plan: {
        action: "replace",
        reply:
          "🔴 NGUY HIỂM (5/100) cho USDT: trượt giá Jupiter lên tới 99.99% và Top-10 nắm 99.5%. Không nên vào lệnh $2,000. Chi tiết thêm một đoạn văn dài lê thê lặp lại tất cả các thanh trượt và năm tiêu chí đã có trong danh sách mở rộng khiến khung chat bị rối và khó đọc trên màn hình nhỏ.",
        newNodes: [
          { kind: "pool-root", title: "USDT / USDT" },
          { kind: "genui-app", title: "Phán quyết USDT", genUiApp: spec },
        ],
      },
      currentGraph: { nodes: [], edges: [] },
      activePoolAddress: FAKE_USDT_POOL.address,
      evidence: rugEvidence,
      prompt: "Vào $2k con này an toàn không?",
      overrides: { capitalUsd: 2_000 },
      plannerSource: "llm",
      toolTrace: [],
    });

    expect(materialized.verdictChecklist).not.toBeNull();
    expect(materialized.verdictChecklist?.level).toBe("danger");
    expect(materialized.verdictChecklist?.score).toBeLessThanOrEqual(25);
    expect(materialized.verdictChecklist?.checks).toHaveLength(5);
    // First prose line kept concise (<= 260 chars), verified KPIs on line 2
    const [proseLine] = materialized.reply.split("\n");
    expect(proseLine.length).toBeLessThanOrEqual(260);
  });
});
