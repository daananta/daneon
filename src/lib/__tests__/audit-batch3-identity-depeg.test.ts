import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { NextRequest } from "next/server";
import { POST as simulatePost } from "@/app/api/protocol-simulate/route";
import { runAgentGenUi } from "@/lib/agent-genui";
import * as gecko from "@/lib/coingecko";
import { buildExecutionFlowFromGenUi } from "@/lib/execution-flow";
import { buildWalletSurgerySpec } from "@/lib/genui/presets/wallet-surgery";
import * as genuiTools from "@/lib/genui/tools";
import type { GatheredEvidence } from "@/lib/genui/types";
import { readIntent } from "@/lib/harness/intent";
import { mismatch } from "@/lib/harness/intent-check";
import {
  fetchSolanaMintOnChainIntel,
  type SolanaMintOnChainIntel,
} from "@/lib/solana-onchain";
import {
  PAXG_SOLANA_MINT,
  SOL_MINT,
  TOKEN_PROGRAM_ID,
  USDC_MINT,
  USDT_MINT,
} from "@/lib/solana-assets";
import { compileStrategyIR } from "@/lib/strategy-ir/compiler";
import { executionIssue, tokenAuditIssue } from "@/lib/strategy-ir/execution-availability";
import { compileLossBudgetStrategy } from "@/lib/strategy-ir/legs/loss-budget";
import { buildStarterFallbackIR } from "@/lib/strategy-ir/starter-fallback";
import { buildStrategyWidgets } from "@/lib/strategy-ir/widget-builder";
import type { StrategyIR } from "@/lib/strategy-ir/schema";
import type { SolanaPool } from "@/lib/types";
import { walletLedger } from "@/lib/wallet-ledger";

const pk = (seed: number) => new PublicKey(Uint8Array.from({ length: 32 }, (_, i) => (seed * 31 + i * 7 + 1) & 0xff)).toBase58();
const WIF_MINT = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";
const FART_MINT_A = pk(11);
const FART_MINT_B = pk(12);
const FART_POOL_A = pk(13);
const FART_POOL_B = pk(14);
const TEST_MINT_1 = pk(21);
const TEST_MINT_2 = pk(22);
const TEST_MINT_3 = pk(23);
const TEST_POOL_ADDR = pk(24);
const SOL_USDC_POOL_ADDR = "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE";
const SOL_USDT_POOL_ADDR = "7qbRF6YsyGuLUVs6Y1q64bdVrfe4ZcUUz1JRdoVNUJnm";
const SOL_METEORA_POOL_ADDR = "BGm1tav58oGcsQJehL9WXBFXF7D27vZsKefj4xJKD5Y";
const JITO_TOKEN_MINT = pk(31);
const JITO_TOKEN_POOL_ADDR = pk(32);

function makePool(overrides: Partial<SolanaPool> = {}, now = Date.now()): SolanaPool {
  const baseMint = overrides.baseMint ?? SOL_MINT;
  const quoteMint = overrides.quoteMint ?? USDC_MINT;
  const baseSymbol = overrides.baseSymbol ?? "SOL";
  const quoteSymbol = overrides.quoteSymbol ?? "USDC";
  return {
    address: overrides.address ?? SOL_USDC_POOL_ADDR,
    name: overrides.name ?? `${baseSymbol} / ${quoteSymbol} 0.04%`,
    baseSymbol,
    quoteSymbol,
    baseMint,
    quoteMint,
    dexId: overrides.dexId ?? "orca",
    dexName: overrides.dexName ?? "Orca",
    priceUsd: overrides.priceUsd ?? 100,
    quotePriceUsd: overrides.quotePriceUsd ?? 1,
    priceChange24h: 0,
    volume24hUsd: 25_000_000,
    reserveUsd: 50_000_000,
    fdvUsd: null,
    buys24h: 5000,
    sells24h: 5000,
    poolCreatedAt: null,
    baseImageUrl: null,
    feeTierBps: 4,
    estimatedBaseApr: 25,
    healthScore: 90,
    healthLabel: "Strong",
    isSolPaired: false,
    geckoTerminalUrl: "",
    jupiterSwapUrl: "",
    observation: {
      source: "coingecko-pro",
      observedAt: now,
      ...(overrides.observation ?? {}),
    },
    ...overrides,
  };
}

function makeVerifiedClmmPool(
  overrides: Partial<SolanaPool> & { venue: "orca" | "raydium" | "meteora" },
  now = Date.now(),
): SolanaPool {
  const base = makePool(overrides, now);
  return {
    ...base,
    clmmObservation: {
      source: "solana-rpc",
      venue: overrides.venue,
      address: base.address,
      baseMint: base.baseMint,
      quoteMint: base.quoteMint,
      slot: 300_000_000,
      observedAt: now,
    },
  };
}

function makeCompleteOnChain(mint: string, now = Date.now(), decimals = 9): SolanaMintOnChainIntel {
  return {
    mint,
    ok: true,
    rpcStatus: "ok",
    tokenProgram: "spl-token",
    programOwner: TOKEN_PROGRAM_ID,
    decimals,
    rawSupply: "1000000000000000",
    supplyUi: 1_000_000,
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
    top5SupplyPct: 8,
    top10SupplyPct: 13,
    largestAccounts: [],
    largestAccountsStatus: "ok",
    slot: 300_000_000,
    rpcHost: "api.mainnet-beta.solana.com",
    error: null,
    fetchedAt: new Date(now).toISOString(),
  };
}

function makeAuditEvidence(pool: SolanaPool, amountUsdc: number, now = Date.now(), decimals = 9): GatheredEvidence {
  const onChain = makeCompleteOnChain(pool.baseMint, now, decimals);
  const inAtoms = String(Math.round(amountUsdc * 1e6));
  const outAtoms = String(Math.max(1, Math.round((amountUsdc / pool.priceUsd) * 10 ** decimals)));
  const minOutAtoms = String(Math.max(1, Math.floor(Number(outAtoms) * 0.995)));
  return {
    primaryPool: pool,
    pools: [pool],
    risk: {
      mint: pool.baseMint,
      poolAddress: pool.address,
      symbol: pool.baseSymbol,
      effectiveTop10Pct: 13,
      onChain,
      coingecko: {
        mint: pool.baseMint,
        poolAddress: pool.address,
        symbol: pool.baseSymbol,
        name: pool.baseSymbol,
        imageUrl: null,
        gtScore: 90,
        gtVerified: true,
        isHoneypot: false,
        mintAuthority: "no",
        freezeAuthority: "no",
        holdersCount: 1000,
        top10HolderPct: 13,
        categories: [],
        recentTrades: [],
        whaleTradesCount: 0,
        anomalousTradesCount: 0,
        buyVolumeSharePct: 50,
        verdict: "Clean",
        verdictReasons: [],
        source: "coingecko-pro",
      },
      unified: {
        riskTier: "low",
        badgeVi: "An toàn",
        badgeEn: "Low Risk",
        score: 95,
        reasonsVi: [],
        reasonsEn: [],
        hardBlockFlags: [],
      } as unknown as NonNullable<GatheredEvidence["risk"]>["unified"],
    },
    jupiter: {
      comparisonCurve: [],
      fetchedAt: new Date(now).toISOString(),
      recommendedSplits: 1,
      quote: {
        network: "solana",
        source: "jupiter-live",
        inputMint: USDC_MINT,
        outputMint: pool.baseMint,
        inputDecimals: 6,
        outputDecimals: decimals,
        inAmount: inAtoms,
        outAmount: outAtoms,
        otherAmountThreshold: minOutAtoms,
        inAmountUi: amountUsdc,
        outAmountUi: amountUsdc / pool.priceUsd,
        minOutAmountUi: Number(minOutAtoms) / 10 ** decimals,
        amountUsd: amountUsdc,
        swapUsdValue: amountUsdc,
        effectivePriceUsd: pool.priceUsd,
        priceImpactPct: 0.15,
        jupiterPriceImpactPct: 0.15,
        singlePoolImpactPct: 0.2,
        slippageSavingsPct: 0.05,
        slippageSavingsUsd: 0.05,
        slippageBps: 50,
        routePlan: [
          {
            dexLabel: "Orca",
            ammKey: pool.address,
            inputMint: USDC_MINT,
            outputMint: pool.baseMint,
            percent: 100,
          },
        ],
        dexLabels: ["Orca"],
        verdict: "Clean Direct Fill",
        verdictDetail: "Direct fill",
        contextSlot: 300_000_000,
        timeTakenMs: 50,
        observedAt: now,
      },
    },
    volatility: null,
  };
}

beforeEach(() => {
  gecko.clearCoinGeckoCachesForTest();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  gecko.clearCoinGeckoCachesForTest();
});

describe("Batch 3 · N01: exact closed [0.995, 1.005] stable peg band", () => {
  it("accepts exact 0.995 and 1.005 and rejects 0.9949 and 1.0051 in compiler, loss-budget, and wallet-surgery", () => {
    const now = Date.now();
    const auditIr: StrategyIR = {
      mode: "token-audit",
      locale: "en",
      capital: { amount: 100, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -30, maxPct: 50 },
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [{ id: "spot_main", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 100 } }],
    };

    for (const [price, expected] of [
      [0.995, undefined],
      [1.005, undefined],
      [0.9949, "funding"],
      [1.0051, "funding"],
    ] as const) {
      const pool = makePool({ quotePriceUsd: price }, now);
      const { spec } = compileStrategyIR(auditIr, makeAuditEvidence(pool, 100, now), { now });
      expect(spec.projectionOnly, `compiler USDC=${price}`).toBe(expected);
      expect(executionIssue(spec, pool, now), `executionIssue USDC=${price}`).toBe(expected);
    }

    // Loss-budget compiler
    const paxgPool = makePool({
      address: "PaxgPoo1111111111111111111111111111111111111",
      baseSymbol: "PAXG",
      baseMint: PAXG_SOLANA_MINT,
      priceUsd: 2700,
    }, now);
    const lbIr: StrategyIR = {
      mode: "strategy",
      locale: "en",
      capital: { amount: 1000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -30, maxPct: 30 },
      maxLossUsd: 100,
      crashShockPct: -30,
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [],
    };
    const lbPool995 = makeVerifiedClmmPool({ venue: "orca", quotePriceUsd: 0.995 }, now);
    const lbPool9949 = makeVerifiedClmmPool({ venue: "orca", quotePriceUsd: 0.9949 }, now);
    const makeScan = (p: SolanaPool) => ({
      primaryCrypto: { pool: p, category: "crypto-major" as const, sigmaAnnualPct: 70, maxDrawdown90dPct: -25, smoothAprWidePct: 18, smoothAprMidPct: 24, smoothAprTightPct: 30 },
      secondaryCrypto: null,
      goldRwa: { pool: paxgPool, category: "rwa-gold" as const, sigmaAnnualPct: 15, maxDrawdown90dPct: -5, smoothAprWidePct: 0, smoothAprMidPct: 0, smoothAprTightPct: 0 },
      equityRwa: null,
      scannedCount: 2,
      filteredOutCount: 0,
      jupiterSlippagePct: 0.1,
      solCandles90d: [],
      goldCandles90d: [],
      ohlcvSource: "coingecko-pro" as const,
    });
    const res995 = compileLossBudgetStrategy({
      ir: lbIr,
      scan: makeScan(lbPool995),
      primary: { symbol: "SOL", mint: SOL_MINT, priceUsd: 100, poolAddress: lbPool995.address, pool: lbPool995 },
      evidence: { primaryPool: lbPool995, pools: [lbPool995, paxgPool], risk: null, jupiter: null, volatility: null },
      now,
    });
    expect(res995.spec.projectionOnly).toBeUndefined();
    const res9949 = compileLossBudgetStrategy({
      ir: lbIr,
      scan: makeScan(lbPool9949),
      primary: { symbol: "SOL", mint: SOL_MINT, priceUsd: 100, poolAddress: lbPool9949.address, pool: lbPool9949 },
      evidence: { primaryPool: lbPool9949, pools: [lbPool9949, paxgPool], risk: null, jupiter: null, volatility: null },
      now,
    });
    expect(res9949.spec.projectionOnly).toBe("funding");

    // Wallet surgery stable treasury
    const makeWalletSpec = (usdcPrice: number) => {
      const solPool = makePool({ quotePriceUsd: 1 }, now);
      const portfolio = {
        address: "DemoWallet111111111111111111111111111111111",
        rpcSource: "demo-paper-wallet",
        fetchedAt: new Date(now).toISOString(),
        solBalance: 0,
        solPriceUsd: 100,
        totalValueUsd: 1000 * usdcPrice,
        unpricedCount: 0,
        defiIncomplete: false,
        defiPositions: [],
        tokenCount: 1,
        token2022Count: 0,
        holdings: [
          {
            mint: USDC_MINT,
            symbol: "USDC",
            name: "USD Coin",
            decimals: 6,
            amount: 1000,
            priceUsd: usdcPrice,
            valueUsd: 1000 * usdcPrice,
            tokenProgram: "spl-token" as const,
          },
        ],
      };
      const ledger = walletLedger(portfolio);
      return buildWalletSurgerySpec({
        report: {
          label: "Demo",
          address: portfolio.address,
          source: "demo-wallet" as const,
          rpcSource: "demo-paper-wallet",
          redFlagCount: 0,
          maxExitSlippagePct: 0.1,
          fetchedAt: portfolio.fetchedAt,
          totalValueUsd: portfolio.totalValueUsd,
          tokenCount: 1,
          token2022Count: 0,
          riskyBeforeUsd: 0,
          goldBeforeUsd: 0,
          stableBeforeUsd: portfolio.totalValueUsd,
          riskySharePct: 0,
          topRiskSymbol: "—",
          topRiskSharePct: 0,
          solCandles90d: [],
          goldCandles90d: [],
          ohlcvSource: "fallback" as const,
          auditedHoldings: [
            {
              ...portfolio.holdings[0],
              bucket: "stable",
              weightPct: 100,
              hasPermanentDelegate: false,
              mintAuthorityActive: false,
              freezeAuthorityActive: false,
              transferFeeBps: 0,
              flagsVi: [],
              flagsEn: [],
              riskLevel: "ok" as const,
              exitSlippagePct: 0.1,
            },
          ],
          ledger,
        },
        pool: solPool,
        rebalanceTargetPool: solPool,
        solPool,
        paxgPool,
        isVi: false,
      });
    };
    expect(makeWalletSpec(0.995).projectionOnly).toBeUndefined();
    expect(makeWalletSpec(0.9949).projectionOnly).toBe("funding");
  });
});

describe("Batch 3 · B10: depeg gate covers execution pools, conflicts, and live pool changes", () => {
  it("blocks strategy when pinned SOL/USDT PumpSwap is clean but execution Meteora SOL/USDC pool has depegged USDC (0.72 or 1.04)", () => {
    const now = Date.now();
    const solUsdtPump = makePool({
      address: SOL_USDT_POOL_ADDR,
      name: "SOL / USDT 0.25%",
      baseSymbol: "SOL",
      quoteSymbol: "USDT",
      baseMint: SOL_MINT,
      quoteMint: USDT_MINT,
      dexId: "pumpswap",
      dexName: "PumpSwap",
      priceUsd: 100,
      quotePriceUsd: 1.0,
    }, now);

    const ir: StrategyIR = {
      mode: "strategy",
      locale: "en",
      capital: { amount: 1000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -30, maxPct: 50 },
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [
        {
          id: "lp_meteora",
          kind: "clmm-lp",
          dex: "meteora",
          baseAsset: "SOL",
          quoteAsset: "USDC",
          lowerPct: -15,
          upperPct: 15,
          funding: { source: "wallet", weightPct: 100 },
        },
      ],
    };

    for (const badUsdcPrice of [0.72, 1.04]) {
      const solUsdcMeteora = makeVerifiedClmmPool({
        venue: "meteora",
        address: SOL_METEORA_POOL_ADDR,
        name: "SOL / USDC 0.10%",
        baseSymbol: "SOL",
        quoteSymbol: "USDC",
        baseMint: SOL_MINT,
        quoteMint: USDC_MINT,
        dexId: "meteora-dlmm",
        dexName: "Meteora",
        priceUsd: 100,
        quotePriceUsd: badUsdcPrice,
      }, now);

      const evidence: GatheredEvidence = {
        primaryPool: solUsdtPump,
        pools: [solUsdtPump, solUsdcMeteora],
        risk: null,
        jupiter: null,
        volatility: null,
      };
      const { spec } = compileStrategyIR(ir, evidence, { now });
      expect(spec.projectionOnly, `USDC=${badUsdcPrice}`).toBe("funding");
      expect(executionIssue(spec, solUsdtPump, now), `executionIssue USDC=${badUsdcPrice}`).toBe("funding");
    }
  });

  it("blocks a previously valid 100 USDC plan when the live pool updates 4s later with depegged USDC = 0.72", () => {
    const now = Date.now();
    const initialPool = makePool({ quotePriceUsd: 1.0 }, now);
    const ir: StrategyIR = {
      mode: "token-audit",
      locale: "en",
      capital: { amount: 100, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -30, maxPct: 50 },
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [{ id: "spot_main", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 100 } }],
    };
    const { spec } = compileStrategyIR(ir, makeAuditEvidence(initialPool, 100, now), { now });
    expect(spec.projectionOnly).toBeUndefined();
    expect(executionIssue(spec, initialPool, now)).toBeUndefined();

    // 4 seconds later, same address, mints, DEX, but live pool reports USDC = 0.72
    const liveDepeggedPool = makePool({ quotePriceUsd: 0.72 }, now + 4_000);
    expect(executionIssue(spec, liveDepeggedPool, now + 4_000)).toBe("funding");
  });
});

describe("Batch 3 · B12: ambiguous secondary mint is rejected and never re-inferred by allPools order", () => {
  it("sets projectionOnly=identity and keeps step_dest.inputMint deterministic regardless of allPools ordering", () => {
    const now = Date.now();
    const wifPool = makePool({
      address: "WifPoo11111111111111111111111111111111111111",
      baseSymbol: "WIF",
      baseMint: WIF_MINT,
      priceUsd: 2,
    }, now);
    const solPool = makePool({}, now);
    const fartPoolA = makePool({
      address: FART_POOL_A,
      baseSymbol: "FARTCOIN",
      baseMint: FART_MINT_A,
      priceUsd: 0.5,
    }, now);
    const fartPoolB = makePool({
      address: FART_POOL_B,
      baseSymbol: "FARTCOIN",
      baseMint: FART_MINT_B,
      quoteSymbol: "WIF",
      quoteMint: WIF_MINT,
      priceUsd: 0.5,
    }, now);

    const ir: StrategyIR = {
      mode: "strategy",
      locale: "en",
      capital: { amount: 1000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -30, maxPct: 50 },
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [
        { id: "primary", kind: "spot", asset: "WIF", funding: { source: "wallet", weightPct: 50 } },
        { id: "supply", kind: "supply", protocol: "kamino", asset: "FARTCOIN", funding: { source: "wallet", weightPct: 50 } },
        { id: "dest", kind: "spot", asset: "SOL", funding: { source: "leg", legId: "supply", sharePct: 100 } },
      ],
    };

    const { spec } = compileStrategyIR(ir, {
      primaryPool: wifPool,
      pools: [wifPool, solPool, fartPoolA, fartPoolB],
      risk: null,
      jupiter: null,
      volatility: null,
    }, { now });

    expect(spec.projectionOnly).toBe("identity");
    expect(executionIssue(spec, wifPool, now)).toBe("identity");

    const genUiNode = {
      id: "genui_ambig",
      kind: "genui-app" as const,
      title: "Ambiguous FARTCOIN",
      poolAddress: wifPool.address,
      collapsed: false,
      params: { capitalUsd: 1000, rangeMinPct: -15, rangeMaxPct: 15, shockPct: 0, hedgeShiftPct: 0, goldWeightPct: 0, usdcWeightPct: 0, horizonDays: 30 },
      genUiApp: spec,
      genUiValues: {},
    };
    // Even if passed directly to buildExecutionFlowFromGenUi, reversing allPools MUST NOT pick A or B
    const flowAB = buildExecutionFlowFromGenUi({
      genUiNode,
      pool: wifPool,
      allPools: [fartPoolA, fartPoolB, wifPool, solPool],
    });
    const flowBA = buildExecutionFlowFromGenUi({
      genUiNode,
      pool: wifPool,
      allPools: [fartPoolB, fartPoolA, wifPool, solPool],
    });
    const destAB = flowAB.steps.find((s) => s.id === "step_dest");
    const destBA = flowBA.steps.find((s) => s.id === "step_dest");
    expect(destAB?.inputMint ?? "").toBe("");
    expect(destBA?.inputMint ?? "").toBe("");
  });
});

describe("Batch 3 · B13: incomplete RPC mint intel is never ok, cached, Revoked, or SAFE", () => {
  it("rejects RPC mint payload missing isInitialized/decimals/authorities and blocks SAFE 6/6 in protocol-simulate", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("coingecko") || url.includes("geckoterminal")) {
        return new Response(
          JSON.stringify({
            data: {
              id: `solana_${TEST_POOL_ADDR}`,
              attributes: {
                address: TEST_POOL_ADDR,
                name: "TEST / USDC 0.3%",
                reserve_in_usd: "50000000",
                base_token_price_usd: "1.5",
                volume_usd: { h24: "12000000" },
                transactions: { h24: { buys: 5000, sells: 5000 } },
              },
              relationships: {
                base_token: { data: { id: `solana_${TEST_MINT_1}` } },
                quote_token: { data: { id: `solana_${USDC_MINT}` } },
              },
            },
            included: [
              { id: `solana_${TEST_MINT_1}`, type: "token", attributes: { address: TEST_MINT_1, symbol: "TEST" } },
              { id: `solana_${USDC_MINT}`, type: "token", attributes: { address: USDC_MINT, symbol: "USDC" } },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("jup.ag")) {
        return new Response(
          JSON.stringify({
            inputMint: USDC_MINT,
            outputMint: TEST_MINT_1,
            inAmount: "1000000000",
            outAmount: "666666666666",
            priceImpactPct: "0.002",
            routePlan: [{ swapInfo: { label: "Orca" } }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      const rpcBody = init?.body ? JSON.parse(String(init.body)) : {};
      if (rpcBody.method === "getTokenLargestAccounts") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: { context: { slot: 300_000_000 }, value: [{ address: "Holder1111111111111111111111111111111111111", amount: "130000" }] },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      // Incomplete RPC mint info: ONLY supply! Missing isInitialized, decimals, mintAuthority, freezeAuthority
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: {
            context: { slot: 300_000_000 },
            value: {
              owner: TOKEN_PROGRAM_ID,
              data: {
                program: "spl-token",
                parsed: {
                  type: "mint",
                  info: {
                    supply: "1000000",
                  },
                },
              },
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const intel = await fetchSolanaMintOnChainIntel(TEST_MINT_1);
    expect(intel.ok).toBe(false);
    expect(intel.rpcStatus).toBe("error");

    const req = new NextRequest("http://localhost:3000/api/protocol-simulate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        protocol: "solana-audit",
        inputMint: USDC_MINT,
        outputMint: TEST_MINT_1,
        outputSymbol: "TEST",
        poolAddress: TEST_POOL_ADDR,
        amountUsd: 1000,
      }),
    });
    const res = await simulatePost(req);
    const json = await res.json();
    expect(json.ok).toBe(false);
    expect(json.auditVerdict).toBeNull();
    expect(fetchSpy).toHaveBeenCalled();
  });

  it("rejects initialized mint missing mintAuthority/freezeAuthority keys and never renders 'Revoked'", async () => {
    const now = Date.now();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: {
            context: { slot: 300_000_000 },
            value: {
              owner: TOKEN_PROGRAM_ID,
              data: {
                program: "spl-token",
                parsed: {
                  type: "mint",
                  info: {
                    isInitialized: true,
                    decimals: 9,
                    supply: "1000000000",
                    // mintAuthority & freezeAuthority keys intentionally omitted!
                  },
                },
              },
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const intel = await fetchSolanaMintOnChainIntel(TEST_MINT_2);
    expect(intel.ok).toBe(false);

    const pool = makePool({ address: TEST_POOL_ADDR, baseSymbol: "TEST", baseMint: TEST_MINT_2 }, now);
    const ev = makeAuditEvidence(pool, 1000, now, 9);
    ev.risk!.onChain = intel;
    expect(tokenAuditIssue(pool, { symbol: "USDC", amount: 1000 }, ev, now)).toBe("identity");

    const ir: StrategyIR = {
      mode: "token-audit",
      locale: "en",
      capital: { amount: 1000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -30, maxPct: 50 },
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [{ id: "spot_main", kind: "spot", asset: "TEST", funding: { source: "wallet", weightPct: 100 } }],
    };
    const widgets = buildStrategyWidgets({
      ir,
      targetLocale: "en",
      primary: { symbol: "TEST", mint: TEST_MINT_2, priceUsd: 1.5, poolAddress: TEST_POOL_ADDR, pool },
      evidence: ev,
      sortedLegs: ir.legs,
      fragments: [],
      mergedInputs: [],
      economicAlerts: [],
      shockMin: -30,
      shockMax: 50,
    });
    expect(JSON.stringify(widgets)).not.toContain("Revoked");
  });
});

describe("Batch 3 · B14: audit rejects pool metadata belonging to a different token (live & cache hit)", () => {
  it("fails closed when poolAddress points to SOL/USDC ($50M TVL) while outputMint is TEST (both live and freshPoolSnapshot cache hit)", async () => {
    const solUsdcRawPayload = {
      data: {
        id: `solana_${SOL_USDC_POOL_ADDR}`,
        attributes: {
          address: SOL_USDC_POOL_ADDR,
          name: "SOL / USDC 0.04%",
          reserve_in_usd: "50000000",
          base_token_price_usd: "100",
          quote_token_price_usd: "1",
          volume_usd: { h24: "25000000" },
          transactions: { h24: { buys: 5000, sells: 5000 } },
        },
        relationships: {
          base_token: { data: { id: `solana_${SOL_MINT}` } },
          quote_token: { data: { id: `solana_${USDC_MINT}` } },
        },
      },
      included: [
        { id: `solana_${SOL_MINT}`, type: "token", attributes: { address: SOL_MINT, symbol: "SOL" } },
        { id: `solana_${USDC_MINT}`, type: "token", attributes: { address: USDC_MINT, symbol: "USDC" } },
      ],
    };

    const mockAuditFetch = () =>
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes("/trades")) {
          return new Response(JSON.stringify({ data: [] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (url.includes("/pools/") && url.includes(SOL_USDC_POOL_ADDR)) {
          return new Response(JSON.stringify(solUsdcRawPayload), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (url.includes("/tokens/")) {
          return new Response(
            JSON.stringify({
              data: {
                attributes: {
                  gt_score: 85,
                  holders: { distribution_percentage: { top_10: "13" } },
                  gt_score_details: { pool: 90, transaction: 90, creation: 90, info: 90, holders: 90 },
                },
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.includes("jup.ag")) {
          return new Response(
            JSON.stringify({
              inputMint: USDC_MINT,
              outputMint: TEST_MINT_3,
              inAmount: "1000000000",
              outAmount: "666666666666",
              priceImpactPct: "0.002",
              routePlan: [{ swapInfo: { label: "Orca" } }],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        const rpcBody = init?.body ? JSON.parse(String(init.body)) : {};
        if (rpcBody.method === "getTokenLargestAccounts") {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              result: {
                context: { slot: 300_000_000 },
                value: [{ address: "Holder1111111111111111111111111111111111111", amount: "130000000" }],
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: {
              context: { slot: 300_000_000 },
              value: {
                owner: TOKEN_PROGRAM_ID,
                data: {
                  program: "spl-token",
                  parsed: {
                    type: "mint",
                    info: {
                      isInitialized: true,
                      decimals: 9,
                      supply: "1000000000",
                      mintAuthority: null,
                      freezeAuthority: null,
                    },
                  },
                },
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      });

    // Case 1: Live CoinGecko fetch returns SOL/USDC pool for TEST_MINT audit
    mockAuditFetch();
    const reqLive = new NextRequest("http://localhost:3000/api/protocol-simulate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        protocol: "solana-audit",
        inputMint: USDC_MINT,
        outputMint: TEST_MINT_3,
        outputSymbol: "TEST",
        poolAddress: SOL_USDC_POOL_ADDR,
        amountUsd: 1000,
      }),
    });
    const resLive = await simulatePost(reqLive);
    const jsonLive = await resLive.json();
    expect(jsonLive.ok).toBe(false);
    expect(jsonLive.auditVerdict).toBeNull();

    // Case 2: Cache hit via freshPoolSnapshot(SOL_USDC_POOL_ADDR) MUST ALSO reject!
    vi.spyOn(gecko, "freshPoolSnapshot").mockReturnValue({
      json: solUsdcRawPayload,
      source: "coingecko-pro",
      fetchedAt: new Date().toISOString(),
    });
    const reqCache = new NextRequest("http://localhost:3000/api/protocol-simulate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        protocol: "solana-audit",
        inputMint: USDC_MINT,
        outputMint: TEST_MINT_3,
        outputSymbol: "TEST",
        poolAddress: SOL_USDC_POOL_ADDR,
        amountUsd: 1000,
      }),
    });
    const resCache = await simulatePost(reqCache);
    const jsonCache = await resCache.json();
    expect(jsonCache.ok).toBe(false);
    expect(jsonCache.auditVerdict).toBeNull();
  });
});

describe("Batch 3 · N05 & B11: unlisted ticker JITO round-trip and refreshTarget mint/pool pinning", () => {
  it.each(["en", "vi"] as const)(
    "N05: parses and compiles fallback refresh prompt for unlisted ticker JITO (%s) without misreading as Jito staking",
    async (locale) => {
      const now = Date.now();
      const prompt =
        locale === "vi"
          ? "Mô phỏng mua JITO với 700.1250 USDC trong 30 ngày, SL 15%, TP 35%"
          : "Simulate buying JITO with 700.125 USDC for 30 days, SL 15%, TP 35%";

      const intent = readIntent(prompt, locale);
      expect(intent.buy).toBe(true);
      expect(intent.target).toBe("JITO");
      expect(intent.stake).toBe(false);

      const ir = buildStarterFallbackIR(prompt, locale, "JITO", "USDC");
      expect(ir.mode).toBe("token-audit");
      expect(ir.legs).toHaveLength(1);
      expect(ir.legs[0]).toMatchObject({ kind: "spot", asset: "JITO", stopLossPct: 15, takeProfitPct: 35 });
      expect(mismatch(intent, ir)).toBeUndefined();

      const jitoPool = makePool({
        address: JITO_TOKEN_POOL_ADDR,
        baseSymbol: "JITO",
        baseMint: JITO_TOKEN_MINT,
        priceUsd: 2.5,
      }, now);
      const ev = makeAuditEvidence(jitoPool, 700.125, now, 9);
      vi.spyOn(genuiTools, "resolvePoolByAddress").mockResolvedValue(jitoPool);
      vi.spyOn(genuiTools.AgentToolRunner.prototype, "inspectTokenAndOnChainRisk").mockImplementation(async function (this: genuiTools.AgentToolRunner) {
        this.evidence.risk = ev.risk;
        return ev.risk as unknown as Record<string, unknown>;
      });
      vi.spyOn(genuiTools.AgentToolRunner.prototype, "checkJupiterExecution").mockImplementation(async function (this: genuiTools.AgentToolRunner) {
        this.evidence.jupiter = ev.jupiter;
        return ev.jupiter as unknown as Record<string, unknown>;
      });
      vi.spyOn(genuiTools.AgentToolRunner.prototype, "analyzeOhlcvVolatility90d").mockResolvedValue({});

      const res = await runAgentGenUi({
        prompt,
        currentGraph: { nodes: [], edges: [] },
        activePoolAddress: JITO_TOKEN_POOL_ADDR,
        locale,
      });

      expect(res.action).not.toBe("reply");
      const genNode = res.nextGraph.nodes.find((n) => n.kind === "genui-app");
      expect(genNode?.genUiApp?.evaluatedSpotMint).toBe(JITO_TOKEN_MINT);
      expect(genNode?.genUiApp?.executionSteps?.some((s) => s.protocol === "jito" || s.action === "stake")).toBe(false);
    },
  );

  it("B11: refreshTarget pins original FARTCOIN mint/pool A even when activePoolAddress has switched to FARTCOIN pool B", async () => {
    const now = Date.now();
    const poolA = makePool({
      address: FART_POOL_A,
      baseSymbol: "FARTCOIN",
      baseMint: FART_MINT_A,
      dexId: "orca",
      dexName: "Orca",
      priceUsd: 0.45,
    }, now);
    const poolB = makePool({
      address: FART_POOL_B,
      baseSymbol: "FARTCOIN",
      baseMint: FART_MINT_B,
      dexId: "pumpswap",
      dexName: "PumpSwap",
      priceUsd: 0.99,
    }, now);

    vi.spyOn(genuiTools, "resolvePoolByAddress").mockImplementation(async (addr: string) => {
      if (addr === FART_POOL_A) return poolA;
      if (addr === FART_POOL_B) return poolB;
      return null;
    });
    vi.spyOn(genuiTools.AgentToolRunner.prototype, "inspectTokenAndOnChainRisk").mockImplementation(async function (
      this: genuiTools.AgentToolRunner,
      params,
    ) {
      const targetPool = params.poolAddress === FART_POOL_A ? poolA : poolB;
      const ev = makeAuditEvidence(targetPool, 700.125, now, 6);
      this.evidence.risk = ev.risk;
      return ev.risk as unknown as Record<string, unknown>;
    });
    vi.spyOn(genuiTools.AgentToolRunner.prototype, "checkJupiterExecution").mockImplementation(async function (
      this: genuiTools.AgentToolRunner,
      params,
    ) {
      const targetPool = params.outputMint === FART_MINT_A ? poolA : poolB;
      const ev = makeAuditEvidence(targetPool, 700.125, now, 6);
      this.evidence.jupiter = ev.jupiter;
      return ev.jupiter as unknown as Record<string, unknown>;
    });
    vi.spyOn(genuiTools.AgentToolRunner.prototype, "analyzeOhlcvVolatility90d").mockResolvedValue({});

    // Even if activePoolAddress is B, refreshTarget pins pool A / mint A!
    const res = await runAgentGenUi({
      prompt: "Simulate buying FARTCOIN with 700.125 USDC for 30 days",
      currentGraph: { nodes: [], edges: [] },
      activePoolAddress: FART_POOL_B,
      locale: "en",
      refreshTarget: {
        nodeId: "genui_app_1",
        mint: FART_MINT_A,
        symbol: "FARTCOIN",
        poolAddress: FART_POOL_A,
        venue: "orca",
        mode: "token-audit",
      },
    } as Parameters<typeof runAgentGenUi>[0]);

    expect(res.action).not.toBe("reply");
    const genNode = res.nextGraph.nodes.find((n) => n.kind === "genui-app");
    expect(genNode?.genUiApp?.evaluatedSpotMint).toBe(FART_MINT_A);
    expect(genNode?.genUiApp?.swapTargetPoolAddress).toBe(FART_POOL_A);

    // If pool A now resolves to mint B (mismatch), refuse to attach a plan for mint B!
    vi.spyOn(genuiTools, "resolvePoolByAddress").mockResolvedValue({
      ...poolA,
      baseMint: FART_MINT_B,
    });
    const mismatched = await runAgentGenUi({
      prompt: "Simulate buying FARTCOIN with 700.125 USDC for 30 days",
      currentGraph: { nodes: [], edges: [] },
      activePoolAddress: FART_POOL_B,
      locale: "en",
      refreshTarget: {
        nodeId: "genui_app_1",
        mint: FART_MINT_A,
        symbol: "FARTCOIN",
        poolAddress: FART_POOL_A,
        venue: "orca",
        mode: "token-audit",
      },
    } as Parameters<typeof runAgentGenUi>[0]);
    expect(mismatched.action).toBe("reply");
    expect(mismatched.newlyAddedNodeIds).toEqual([]);
  });
});
