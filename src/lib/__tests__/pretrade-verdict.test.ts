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
  formatPreTradeVerdictHeadline,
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

describe("evaluatePreTradeVerdict 6-check pure Checklist Verdict engine (zero /100 scoring)", () => {
  it("classifies clean native SOL/USDC (even with 59.2% wSOL DeFi vault Top-10) as 🟢 SAFE · 6/6 checks with no /100 score", () => {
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
      volume24hUsd: 210_000_000,
      txns24h: 185_000,
      jupiterImpactPct: 0.02,
      tradeAmountUsd: 2_000,
    });

    expect(cleanSol.level).toBe("safe");
    expect("score" in cleanSol).toBe(false);
    expect(cleanSol.totalCount).toBe(6);
    expect(cleanSol.passedCount).toBe(6);
    expect(cleanSol.warnCount).toBe(0);
    expect(cleanSol.failedCount).toBe(0);
    expect(cleanSol.maxLossUsd).toBeCloseTo(400.32, 1);

    const headlineVi = formatPreTradeVerdictHeadline(cleanSol, true);
    const headlineEn = formatPreTradeVerdictHeadline(cleanSol, false);
    expect(headlineVi).toBe("🟢 AN TOÀN · Đạt 6/6 kiểm tra");
    expect(headlineEn).toBe("🟢 SAFE · Passed 6/6 checks");
    expect(headlineVi).not.toMatch(/\/100/);
    expect(headlineEn).not.toMatch(/\/100/);

    const top10Check = cleanSol.checks.find((c) => c.id === "top10");
    expect(top10Check?.status).toBe("pass");
    expect(top10Check?.detailEn).toContain("59.2%");
  });

  it("classifies bridged ZEC/SOL and institutional cbBTC/USDC with active Mint as 🟡 CAUTION (warn, NOT danger)", () => {
    const zec = evaluatePreTradeVerdict({
      baseMint: "A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS",
      baseSymbol: "ZEC",
      mintAuthorityActive: true,
      freezeAuthorityActive: false,
      isToken2022: false,
      hasPermanentDelegate: false,
      transferFeeBps: 0,
      top10Pct: 68.4,
      tvlUsd: 3_200_000,
      volume24hUsd: 8_500_000,
      txns24h: 2_400,
      jupiterImpactPct: 0.14,
      tradeAmountUsd: 1_000,
    });

    expect(zec.level).toBe("caution");
    expect(zec.failedCount).toBe(0);
    expect(zec.warnCount).toBe(2); // mint (bridged warn) + top10 (40-79% warn)
    expect(zec.passedCount).toBe(4);
    expect(zec.totalCount).toBe(6);
    const zecMint = zec.checks.find((c) => c.id === "mint");
    expect(zecMint?.status).toBe("warn");
    expect(zecMint?.detailVi).toContain("cầu nối");
    expect(formatPreTradeVerdictHeadline(zec, true)).toBe("🟡 CẨN TRỌNG · 2 lưu ý cần biết");
    expect(formatPreTradeVerdictHeadline(zec, false)).toBe("🟡 CAUTION · 2 warnings to note");

    const cbbtc = evaluatePreTradeVerdict({
      baseMint: "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij",
      baseSymbol: "cbBTC",
      mintAuthorityActive: true,
      freezeAuthorityActive: true, // real Coinbase cbBTC has Freeze Authority active on Solana Mainnet!
      isToken2022: false,
      hasPermanentDelegate: false,
      transferFeeBps: 0,
      top10Pct: 84.2, // institutional exchange/bridge vaults -> warn on major/bridged
      tvlUsd: 22_000_000,
      volume24hUsd: 48_000_000,
      txns24h: 19_000,
      jupiterImpactPct: 0.05,
      tradeAmountUsd: 2_000,
    });

    expect(cbbtc.level).toBe("caution");
    expect(cbbtc.failedCount).toBe(0);
    expect(cbbtc.warnCount).toBe(3); // mint + freeze (Coinbase custody) + top10
    expect(cbbtc.checks.find((c) => c.id === "mint")?.status).toBe("warn");
    expect(cbbtc.checks.find((c) => c.id === "freeze")?.status).toBe("warn");
    expect(cbbtc.checks.find((c) => c.id === "top10")?.status).toBe("warn");
  });

  it("classifies regulated RWA NVDAx (Mint + Freeze + PermanentDelegate + Top-10 64.3%) as 🟡 CAUTION with custody warnings (NOT rug DANGER)", () => {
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
      volume24hUsd: 6_100_000,
      txns24h: 920,
      jupiterImpactPct: 0.15,
      tradeAmountUsd: 1_000,
    });

    expect(nvdax.level).toBe("caution");
    expect(nvdax.failedCount).toBe(0);
    expect(nvdax.warnCount).toBe(4); // mint, freeze, token2022 PermanentDelegate, top10
    expect(nvdax.passedCount).toBe(2); // liquidity, slippage
    expect(nvdax.totalCount).toBe(6);

    const t2022 = nvdax.checks.find((c) => c.id === "token2022");
    expect(t2022?.status).toBe("warn");
    expect(t2022?.detailVi).toContain("RWA");
    expect(t2022?.detailEn).toContain("Regulated RWA");
    expect(nvdax.checks.find((c) => c.id === "freeze")?.status).toBe("warn");
    expect(formatPreTradeVerdictHeadline(nvdax, true)).toBe("🟡 CẨN TRỌNG · 4 lưu ý cần biết");
  });

  it("classifies unverified memecoin with active Mint + thin TVL or wash-trade or >= 10% slippage as 🔴 DANGER", () => {
    const memeRug = evaluatePreTradeVerdict({
      baseMint: "MemeRugMint11111111111111111111111111111111",
      baseSymbol: "RUGCAT",
      mintAuthorityActive: true,
      freezeAuthorityActive: true,
      isToken2022: true,
      hasPermanentDelegate: true,
      transferFeeBps: 600, // 6% hidden tax >= 5%
      top10Pct: 86.0,
      tvlUsd: 6_500, // < $10K
      volume24hUsd: 15_000,
      txns24h: 14, // < 30 wash-trade
      jupiterImpactPct: 14.5, // >= 10%
      tradeAmountUsd: 500,
    });

    expect(memeRug.level).toBe("danger");
    expect(memeRug.failedCount).toBe(6);
    expect(memeRug.passedCount).toBe(0);
    expect(memeRug.totalCount).toBe(6);
    expect(formatPreTradeVerdictHeadline(memeRug, true)).toBe("🔴 NGUY HIỂM · 6 rủi ro nghiêm trọng");
    expect(formatPreTradeVerdictHeadline(memeRug, false)).toBe("🔴 HIGH RISK · 6 critical risks");

    // Even a single critical failure (e.g. >= 10% slippage or <30 wash-trade txns) triggers DANGER
    const washMeme = evaluatePreTradeVerdict({
      baseMint: "WashMemeMint1111111111111111111111111111111",
      baseSymbol: "WASH",
      mintAuthorityActive: false,
      freezeAuthorityActive: false,
      isToken2022: false,
      hasPermanentDelegate: false,
      transferFeeBps: 0,
      top10Pct: 28,
      tvlUsd: 180_000,
      txns24h: 12,
      jupiterImpactPct: 0.4,
      tradeAmountUsd: 500,
    });
    expect(washMeme.level).toBe("danger");
    expect(washMeme.failedCount).toBe(1);
    expect(washMeme.checks.find((c) => c.id === "liquidity")?.status).toBe("fail");
  });

  it("flags fake/rug USDT/USDT (Top-10 99.5%, Jupiter slippage 99.99%), homograph ՍЅᎠТ, and fake non-canonical PAXG as 🔴 DANGER", () => {
    const splRug = evaluatePreTradeVerdict({
      baseMint: FAKE_USDT_POOL.baseMint,
      baseSymbol: "USDT",
      mintAuthorityActive: false,
      freezeAuthorityActive: false,
      isToken2022: false,
      hasPermanentDelegate: false,
      transferFeeBps: 0,
      top10Pct: 99.5,
      tvlUsd: 24_640_000,
      txns24h: 130,
      jupiterImpactPct: 99.99,
      tradeAmountUsd: 2_000,
    });

    expect(splRug.level).toBe("danger");
    expect(splRug.totalCount).toBe(6);
    expect(splRug.failedCount).toBe(3); // impersonation token2022 + top10 + slippage
    expect(splRug.maxLossUsd).toBeGreaterThanOrEqual(1_990);
    expect(splRug.effectiveSlippagePct).toBeCloseTo(99.99, 2);

    const unified = evaluateUnifiedSolanaRisk(makeRugOnChainIntel(), makeRugCoinGeckoSafety(), {
      jupiterImpactPct: 99.99,
    });
    expect(unified.verdict).toBe("High Risk");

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
    expect(homographUsdt.failedCount).toBeGreaterThanOrEqual(3);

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
    expect(fakePaxg.failedCount).toBeGreaterThanOrEqual(2);
    expect(fakePaxg.checks.find((c) => c.id === "token2022")?.status).toBe("fail");
    expect(fakePaxg.checks.find((c) => c.id === "slippage")?.status).toBe("fail");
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

  it("builds a 5/5 verified DANGER Quick Verdict Micro-App with ZERO /100 scores and strips legacy /100 from LLM specs & chat replies", () => {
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

    // Zero gauge & zero /100 score anywhere in Quick Verdict Micro-App
    expect(spec.widgets.some((w) => w.type === "gauge")).toBe(false);
    const alerts = spec.widgets.filter((w) => w.type === "alert");
    expect(alerts).toHaveLength(1);
    const alert = alerts[0];
    expect(alert.type === "alert" && alert.severity).toBe("danger");
    if (alert.type === "alert") {
      expect(alert.title).toContain("🔴 NGUY HIỂM");
      expect(alert.title).toContain("rủi ro nghiêm trọng");
      expect(alert.title).not.toMatch(/\/100/);
      expect(alert.message).not.toMatch(/\/100/);
    }

    const evaluated = evaluateGenUiApp(spec, undefined, buildGenUiMarketContext(FAKE_USDT_POOL));
    expect(evaluated.formulaErrors).toEqual([]);
    expect(evaluated.computed.slippageCostUsd).toBeGreaterThanOrEqual(1_900);
    expect(evaluated.computed.slippageCostUsd).toBeCloseTo(1_999.8, 1);
    expect(evaluated.computed.maxLossUsd).toBeLessThanOrEqual(-1_990);

    // Truth guard overrides any LLM spec containing a legacy /100 score or conflicting verdict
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
    if (guardedAlert?.type === "alert") {
      expect(guardedAlert.title).not.toMatch(/\/100/);
    }
    const guardedEval = evaluateGenUiApp(guarded, undefined, buildGenUiMarketContext(FAKE_USDT_POOL));
    expect(guardedEval.computed.slippageCostUsd).toBeGreaterThanOrEqual(1_900);

    // materializeActionPlan attaches 6-check verdictChecklist & strips any LLM-generated "(5/100)" from reply
    const materialized = materializeActionPlan({
      plan: {
        action: "replace",
        reply:
          "🔴 NGUY HIỂM (5/100) cho USDT: trượt giá Jupiter lên tới 99.99% và Top-10 nắm 99.5%. Không nên vào lệnh $2,000. Chi tiết thêm một đoạn văn dài lê thê lặp lại tất cả các thanh trượt và tiêu chí đã có trong danh sách mở rộng khiến khung chat bị rối và khó đọc trên màn hình nhỏ.",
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
    expect(materialized.verdictChecklist?.checks).toHaveLength(6);
    expect(materialized.reply).not.toMatch(/\/100/);
    const [proseLine] = materialized.reply.split("\n");
    expect(proseLine.length).toBeLessThanOrEqual(260);

    // update_genui path ALSO routes through Quick Verdict truth guard and syncs exact checklist count
    const wrongCountSpec = {
      ...spec,
      widgets: spec.widgets.map((w) =>
        w.type === "alert" ? { ...w, title: "🔴 NGUY HIỂM — 99 rủi ro nghiêm trọng" } : w,
      ),
    };
    const updatedMat = materializeActionPlan({
      plan: {
        action: "update_genui",
        targetNodeId: "node_verdict_1",
        reply: "🔴 NGUY HIỂM cho USDT.",
        newNodes: [{ kind: "genui-app", title: "Phán quyết USDT", genUiApp: wrongCountSpec }],
      },
      currentGraph: {
        nodes: [
          {
            id: "node_verdict_1",
            kind: "genui-app",
            title: "Phán quyết USDT",
            poolAddress: FAKE_USDT_POOL.address,
            collapsed: false,
            expanded: true,
            params: {
              capitalUsd: 2000,
              rangeMinPct: -15,
              rangeMaxPct: 15,
              horizonDays: 30,
              shockPct: -20,
              hedgeShiftPct: 20,
              goldWeightPct: 30,
              usdcWeightPct: 20,
            },
            position: { x: 0, y: 0 },
            genUiApp: spec,
          },
        ],
        edges: [],
      },
      activePoolAddress: FAKE_USDT_POOL.address,
      evidence: rugEvidence,
      prompt: "Vào $2k con này an toàn không?",
      overrides: { capitalUsd: 2_000 },
      plannerSource: "llm",
      toolTrace: [],
    });
    const updatedAlert = updatedMat.nextGraph.nodes[0]?.genUiApp?.widgets.find(
      (w) => w.type === "alert",
    );
    expect(updatedAlert?.type === "alert" && updatedAlert.title).toBe(
      formatPreTradeVerdictHeadline(updatedMat.verdictChecklist!, true),
    );
  });
});
