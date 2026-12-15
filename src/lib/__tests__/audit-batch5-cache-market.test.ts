import { PublicKey } from "@solana/web3.js";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as solanaIntelGet } from "@/app/api/solana-intel/route";
import * as gecko from "@/lib/coingecko";
import { fetchLpReplay } from "@/lib/genui/pool-replay";
import { AgentToolRunner, poolMetadataCache, resolvePoolByAddress } from "@/lib/genui/tools";
import { DAY_SEC } from "@/lib/market-risk/closed-candles";
import { kaminoReference } from "@/lib/market-risk/kamino-reference";
import { clmmAccounts } from "@/lib/market-risk/orca-fees";
import { SOL_MINT, TOKEN_PROGRAM_ID, USDC_MINT } from "@/lib/solana-assets";
import { fetchSolanaMintOnChainIntel } from "@/lib/solana-onchain";
import { compileStrategyIR } from "@/lib/strategy-ir/compiler";
import { executionIssue } from "@/lib/strategy-ir/execution-availability";
import { fetchEvidenceForStrategyIR } from "@/lib/strategy-ir/evidence-fetcher";
import { validateStrategyIR } from "@/lib/strategy-ir/validator";
import type { SolanaPool } from "@/lib/types";
import recordedOrca from "./fixtures/orca-whirlpool.json";
import { PAXG_POOL, SOL_POOL } from "./helpers/pbt-strategy-ir-arbs";

function pubkey(seed: number, salt = 0): string {
  const buf = Buffer.alloc(32, 0);
  buf.writeUInt32LE(seed + 1, 0);
  buf.writeUInt32LE(salt + 7, 4);
  return new PublicKey(buf).toBase58();
}

function makeMeteoraLbPairAccount() {
  const data = Buffer.alloc(904);
  data.set([33, 11, 49, 98, 181, 101, 177, 13]);
  data.writeUInt16LE(25, 80);
  new PublicKey(SOL_MINT).toBuffer().copy(data, 88);
  new PublicKey(USDC_MINT).toBuffer().copy(data, 120);
  return {
    owner: "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo",
    data: [data.toString("base64"), "base64"],
  };
}

function makeRawCgPool(opts: {
  address: string;
  dexId: string;
  reserveUsd: number;
  volume24hUsd: number;
  baseMint?: string;
  quoteMint?: string;
  name?: string;
}) {
  const baseMint = opts.baseMint ?? SOL_MINT;
  const quoteMint = opts.quoteMint ?? USDC_MINT;
  return {
    id: `solana_${opts.address}`,
    type: "pool",
    attributes: {
      address: opts.address,
      name: opts.name ?? "SOL / USDC 0.04%",
      base_token_price_usd: "100",
      quote_token_price_usd: "1",
      price_change_percentage: { h24: "0" },
      volume_usd: { h24: String(opts.volume24hUsd) },
      reserve_in_usd: String(opts.reserveUsd),
      transactions: { h24: { buys: 1000, sells: 1000 } },
      pool_created_at: "2025-01-01T00:00:00Z",
    },
    relationships: {
      base_token: { data: { id: `solana_${baseMint}` } },
      quote_token: { data: { id: `solana_${quoteMint}` } },
      dex: { data: { id: opts.dexId } },
    },
  };
}

function cgIncluded() {
  return [
    { id: `solana_${SOL_MINT}`, type: "token", attributes: { address: SOL_MINT, symbol: "SOL", name: "Solana", decimals: 9 } },
    { id: `solana_${USDC_MINT}`, type: "token", attributes: { address: USDC_MINT, symbol: "USDC", name: "USD Coin", decimals: 6 } },
    { id: "orca", type: "dex", attributes: { name: "Orca" } },
    { id: "pumpswap", type: "dex", attributes: { name: "PumpSwap" } },
    { id: "raydium-cpmm", type: "dex", attributes: { name: "Raydium CPMM" } },
    { id: "raydium-clmm", type: "dex", attributes: { name: "Raydium CLMM" } },
    { id: "meteora-dlmm", type: "dex", attributes: { name: "Meteora DLMM" } },
  ];
}

beforeEach(() => {
  poolMetadataCache.clear();
  gecko.clearCoinGeckoCachesForTest();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  poolMetadataCache.clear();
  gecko.clearCoinGeckoCachesForTest();
});

describe("Batch 5 · M01: in-flight pending promises are never evicted at 128 keys", () => {
  it("does not evict or duplicate pending CLMM RPC reads when 129 pools are queued", async () => {
    vi.stubEnv("SOLANA_RPC_URL", "https://rpc.batch5.invalid");
    const gate = Promise.withResolvers<void>();
    const seenAddrs = new Map<string, number>();
    let maxChunkSize = 0;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}"));
        const addrs: string[] = body.params?.[0] ?? [];
        maxChunkSize = Math.max(maxChunkSize, addrs.length);
        for (const a of addrs) {
          seenAddrs.set(a, (seenAddrs.get(a) ?? 0) + 1);
        }
        await gate.promise;
        return Response.json({
          result: { context: { slot: 300_000_000 }, value: addrs.map(() => null) },
        });
      }),
    );

    const pools = Array.from({ length: 129 }, (_, i) => ({
      address: pubkey(i, 101),
      baseMint: SOL_MINT,
      quoteMint: USDC_MINT,
      dexId: "meteora-dlmm",
    }));

    // 7 batches of 18 (126) + 1 batch of 3 = 129 distinct pools
    const pendingBatches: Array<Promise<unknown>> = [];
    for (let i = 0; i < 126; i += 18) {
      pendingBatches.push(clmmAccounts(pools.slice(i, i + 18)));
    }
    pendingBatches.push(clmmAccounts(pools.slice(126, 129)));
    // Re-read first key A while all 128/129 are still pending!
    pendingBatches.push(clmmAccounts([pools[0]]));

    await Promise.resolve();
    await Promise.resolve();
    gate.resolve();
    await Promise.all(pendingBatches);

    expect(maxChunkSize).toBeLessThanOrEqual(10);
    // Key A (pools[0]) MUST only have been requested ONCE on RPC, never evicted & duplicated!
    expect(seenAddrs.get(pools[0].address)).toBe(1);
    // Total distinct keys admitted concurrently must not exceed 128
    expect(seenAddrs.size).toBeLessThanOrEqual(128);
  });

  it("does not evict or duplicate pending mint getAccountInfo reads at 129 keys and returns 503 + Retry-After on HTTP", async () => {
    vi.stubEnv("SOLANA_RPC_URL", "https://rpc.mint129.invalid");
    const gate = Promise.withResolvers<void>();
    const accountInfoCalls = new Map<string, number>();

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (!String(url).includes("rpc.mint129.invalid")) {
          return Response.json({ data: { attributes: {} } });
        }
        const body = JSON.parse(String(init?.body ?? "{}"));
        if (body.method === "getTokenLargestAccounts") {
          return Response.json({ result: { context: { slot: 300_000_000 }, value: [] } });
        }
        const mint = String(body.params?.[0] ?? "");
        accountInfoCalls.set(mint, (accountInfoCalls.get(mint) ?? 0) + 1);
        await gate.promise;
        return Response.json({
          result: {
            context: { slot: 300_000_000 },
            value: {
              owner: TOKEN_PROGRAM_ID,
              data: {
                program: "spl-token",
                parsed: {
                  type: "mint",
                  info: {
                    decimals: 6,
                    supply: "1000000000",
                    isInitialized: true,
                    mintAuthority: null,
                    freezeAuthority: null,
                  },
                },
              },
            },
          },
        });
      }),
    );

    const mints = Array.from({ length: 129 }, (_, i) => pubkey(i, 202));
    const reads = mints.map((m) => fetchSolanaMintOnChainIntel(m));
    // Re-read mint A (mints[0]) while all previous reads are still pending!
    const repeatA = fetchSolanaMintOnChainIntel(mints[0]);
    // Also hit /api/solana-intel with a brand new 130th mint while at capacity -> expect HTTP 503 + Retry-After
    const extraMint = pubkey(999, 202);
    const http503Promise = solanaIntelGet(
      new NextRequest(`http://localhost/api/solana-intel?mint=${extraMint}`),
    );

    await Promise.resolve();
    await Promise.resolve();

    const httpRes = await http503Promise;
    expect(httpRes.status).toBe(503);
    expect(Number(httpRes.headers.get("retry-after"))).toBeGreaterThan(0);

    gate.resolve();
    await Promise.all([...reads, repeatA]);

    // Key A must only be queried ONCE, and total RPC getAccountInfo calls must not exceed 128!
    expect(accountInfoCalls.get(mints[0])).toBe(1);
    const totalCalls = [...accountInfoCalls.values()].reduce((s, n) => s + n, 0);
    expect(totalCalls).toBeLessThanOrEqual(128);
  });
});

describe("Batch 5 · M02: outer caches bound expiry by oldest CLMM observation & never trap failed CLMM RPC for 90s", () => {
  it("never serves a 150s-old CLMM observation from poolMetadataCache when top-pools cached it at T+59s", async () => {
    const T = Date.UTC(2030, 5, 1, 10, 0, 0);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T);
    vi.stubEnv("SOLANA_RPC_URL", "https://rpc.m02a.invalid");

    const poolAddr = recordedOrca.address;
    let rpcCalls = 0;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (String(url).includes("rpc.m02a.invalid")) {
          rpcCalls += 1;
          const body = JSON.parse(String(init?.body ?? "{}"));
          const keys: string[] = body.params?.[0] ?? [];
          return Response.json({
            result: {
              context: { slot: 300_000_000 + rpcCalls },
              value: keys.map(() => recordedOrca),
            },
          });
        }
        return Response.json({
          data: [makeRawCgPool({ address: poolAddr, dexId: "orca", reserveUsd: 50_000_000, volume24hUsd: 20_000_000 })],
          included: cgIncluded(),
        });
      }),
    );

    // Step 1: Verify CLMM at T
    await clmmAccounts([{ address: poolAddr, baseMint: SOL_MINT, quoteMint: USDC_MINT, dexId: "orca" }]);
    expect(rpcCalls).toBe(1);

    // Step 2: T + 59s -> fetchSolanaPools reuses CLMM from T
    vi.setSystemTime(T + 59_000);
    const top = await gecko.fetchSolanaPools("", "top-solana");
    expect(top.pools[0].clmmObservation?.observedAt).toBe(T);

    // Step 3: T + 118s -> resolvePoolByAddress
    vi.setSystemTime(T + 118_000);
    await resolvePoolByAddress(poolAddr);

    // Step 4: T + 150s -> resolvePoolByAddress MUST NOT return T (150s old CLMM)!
    vi.setSystemTime(T + 150_000);
    const resolved = await resolvePoolByAddress(poolAddr);
    expect(resolved).not.toBeNull();
    expect(resolved!.clmmObservation).toBeDefined();
    expect(T + 150_000 - resolved!.clmmObservation!.observedAt).toBeLessThan(120_000);
    expect(rpcCalls).toBeGreaterThanOrEqual(2);
  });

  it("recovers CLMM verification after transient RPC null instead of pinning missing clmmObservation for 90s", async () => {
    const T = Date.UTC(2030, 5, 1, 11, 0, 0);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T);
    vi.stubEnv("SOLANA_RPC_URL", "https://rpc.m02b.invalid");

    const poolAddr = recordedOrca.address;
    let rpcCalls = 0;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (String(url).includes("rpc.m02b.invalid")) {
          rpcCalls += 1;
          const body = JSON.parse(String(init?.body ?? "{}"));
          const keys: string[] = body.params?.[0] ?? [];
          return Response.json({
            result: {
              context: { slot: 300_000_000 + rpcCalls },
              // First RPC returns null (transient failure); recovers immediately on call 2+
              value: keys.map(() => (rpcCalls === 1 ? null : recordedOrca)),
            },
          });
        }
        return Response.json({
          data: [makeRawCgPool({ address: poolAddr, dexId: "orca", reserveUsd: 50_000_000, volume24hUsd: 20_000_000 })],
          included: cgIncluded(),
        });
      }),
    );

    const first = await resolvePoolByAddress(poolAddr);
    expect(first?.clmmObservation).toBeUndefined();

    // At T + 61s (still inside 90s poolMetadataCache TTL!), RPC has recovered -> MUST now have clmmObservation!
    vi.setSystemTime(T + 61_000);
    const recovered = await resolvePoolByAddress(poolAddr);
    expect(recovered?.clmmObservation?.venue).toBe("orca");
    expect(rpcCalls).toBeGreaterThanOrEqual(2);
  });
});

describe("Batch 5 · M03: LP venue discovery finds Meteora beyond top-2 and prefers verified Raydium CLMM over CPMM", () => {
  it("finds Meteora DLMM SOL/USDC when PumpSwap (6M) & Raydium CPMM (5M) outrank Meteora (4M)", async () => {
    const T = Date.UTC(2030, 5, 1, 12, 0, 0);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T);
    vi.stubEnv("SOLANA_RPC_URL", "https://rpc.m03.invalid");

    const pumpAddr = pubkey(1, 303);
    const rayCpmmAddr = pubkey(2, 303);
    const meteoraAddr = pubkey(3, 303);
    const orcaPinned: SolanaPool = {
      ...SOL_POOL,
      address: recordedOrca.address,
      dexId: "orca",
      observation: { source: "coingecko-pro", observedAt: T },
      clmmObservation: {
        source: "solana-rpc",
        venue: "orca",
        address: recordedOrca.address,
        baseMint: SOL_MINT,
        quoteMint: USDC_MINT,
        slot: 300_000_000,
        observedAt: T,
      },
    };

    const threePools = [
      makeRawCgPool({ address: pumpAddr, dexId: "pumpswap", reserveUsd: 6_000_000, volume24hUsd: 6_000_000 }),
      makeRawCgPool({ address: rayCpmmAddr, dexId: "raydium-cpmm", reserveUsd: 5_000_000, volume24hUsd: 5_000_000 }),
      makeRawCgPool({ address: meteoraAddr, dexId: "meteora-dlmm", reserveUsd: 4_000_000, volume24hUsd: 4_000_000 }),
    ];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (String(url).includes("rpc.m03.invalid")) {
          const body = JSON.parse(String(init?.body ?? "{}"));
          const keys: string[] = body.params?.[0] ?? [];
          return Response.json({
            result: {
              context: { slot: 300_000_001 },
              value: keys.map((k) => (k === meteoraAddr ? makeMeteoraLbPairAccount() : null)),
            },
          });
        }
        return Response.json({ data: threePools, included: cgIncluded() });
      }),
    );

    const ir = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 1000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      legs: [
        {
          id: "lp",
          kind: "clmm-lp",
          baseAsset: "SOL",
          quoteAsset: "USDC",
          dex: "meteora",
          lowerPct: 15,
          upperPct: 15,
          funding: { source: "wallet", weightPct: 100 },
        },
      ],
    }).ir!;

    const runner = new AgentToolRunner();
    await fetchEvidenceForStrategyIR({
      ir,
      runner,
      activePoolMeta: orcaPinned,
      resolvedBoardPools: [],
    });

    const { spec } = compileStrategyIR(ir, runner.evidence, { now: T });
    expect(spec.projectionOnly).toBeUndefined();
    expect(spec.executionSteps?.find((s) => s.action === "lp")?.poolAddress).toBe(meteoraAddr);
    expect(executionIssue(spec, orcaPinned, T)).toBeUndefined();
  });

  it("prefers verified raydium-clmm even when raydium-cpmm appears earlier in evidence.pools", () => {
    const T = Date.UTC(2030, 5, 1, 12, 5, 0);
    const rayCpmm: SolanaPool = {
      ...SOL_POOL,
      address: pubkey(10, 304),
      dexId: "raydium-cpmm",
      reserveUsd: 10_000_000,
      observation: { source: "coingecko-pro", observedAt: T },
      clmmObservation: undefined,
    };
    const rayClmm: SolanaPool = {
      ...SOL_POOL,
      address: pubkey(11, 304),
      dexId: "raydium-clmm",
      reserveUsd: 4_000_000,
      observation: { source: "coingecko-pro", observedAt: T },
      clmmObservation: {
        source: "solana-rpc",
        venue: "raydium",
        address: pubkey(11, 304),
        baseMint: SOL_MINT,
        quoteMint: USDC_MINT,
        slot: 300_000_000,
        observedAt: T,
      },
    };
    const ir = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 1000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      legs: [
        {
          id: "lp",
          kind: "clmm-lp",
          baseAsset: "SOL",
          quoteAsset: "USDC",
          dex: "raydium",
          lowerPct: 15,
          upperPct: 15,
          funding: { source: "wallet", weightPct: 100 },
        },
      ],
    }).ir!;

    const { spec } = compileStrategyIR(
      ir,
      { primaryPool: rayCpmm, pools: [rayCpmm, rayClmm], risk: null, jupiter: null, volatility: null },
      { now: T },
    );
    expect(spec.projectionOnly).toBeUndefined();
    expect(spec.executionSteps?.find((s) => s.action === "lp")?.poolAddress).toBe(rayClmm.address);
    expect(executionIssue(spec, rayCpmm, T)).toBeUndefined();
  });
});

describe("Batch 5 · M04: unverified Meteora DLMM emits empty executionSteps in loss-budget spec", () => {
  it("returns executionSteps=[] when Meteora DLMM lacks verified clmmObservation, and emits Meteora steps when verified", () => {
    const T = Date.UTC(2030, 5, 1, 13, 0, 0);
    const ir = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 10_000, denomination: "usd", symbol: "USDC" },
      maxLossUsd: 1_000,
      horizonDays: 30,
      legs: [],
    }).ir!;

    const gold: SolanaPool = { ...PAXG_POOL, observation: { source: "coingecko-pro", observedAt: T } };
    const unverifiedMeteora: SolanaPool = {
      ...SOL_POOL,
      dexId: "meteora-dlmm",
      observation: { source: "coingecko-pro", observedAt: T },
      clmmObservation: undefined,
    };
    const blocked = compileStrategyIR(
      ir,
      { primaryPool: unverifiedMeteora, pools: [unverifiedMeteora, gold], risk: null, jupiter: null, volatility: null },
      { now: T },
    ).spec;
    expect(blocked.projectionOnly).toBe("venue");
    expect(blocked.executionSteps).toEqual([]);
    expect(blocked.executionEdges).toEqual([]);
    expect(blocked.swapTargetPoolAddress).toBeUndefined();

    const verifiedMeteora: SolanaPool = {
      ...unverifiedMeteora,
      clmmObservation: {
        source: "solana-rpc",
        venue: "meteora",
        address: unverifiedMeteora.address,
        baseMint: SOL_MINT,
        quoteMint: USDC_MINT,
        slot: 300_000_000,
        observedAt: T,
      },
    };
    const ok = compileStrategyIR(
      ir,
      { primaryPool: verifiedMeteora, pools: [verifiedMeteora, gold], risk: null, jupiter: null, volatility: null },
      { now: T },
    ).spec;
    expect(ok.projectionOnly).toBeUndefined();
    expect(ok.executionSteps?.find((s) => s.action === "lp")).toMatchObject({
      protocol: "meteora",
      poolAddress: verifiedMeteora.address,
    });
  });
});

describe("Batch 5 · M05: 1-candle grace window within <10 minutes after UTC rollover", () => {
  it("accepts 91 contiguous daily candles ending at 00:00 - 2d at 00:01 UTC in both fetchPoolOhlcv90d and fetchLpReplay(90)", async () => {
    const midnight = Date.UTC(2030, 5, 2, 0, 0, 0);
    const throughSec = midnight / 1000;
    const poolAddr = pubkey(1, 505);
    const pool: SolanaPool = {
      ...SOL_POOL,
      address: poolAddr,
      observation: { source: "coingecko-pro", observedAt: midnight + 60_000 },
    };

    // 91 contiguous daily candles ending at throughSec - 2*DAY_SEC (1 candle behind rollover!)
    const bars91 = Array.from({ length: 91 }, (_, i) => [
      throughSec - (92 - i) * DAY_SEC,
      100,
      105,
      95,
      100,
      500_000,
    ]);

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(midnight + 60_000); // 00:01 UTC (< 10 min grace)

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const u = new URL(String(url));
        const isQuoteToken = u.searchParams.get("token") === "quote";
        const isPair = u.searchParams.get("currency") === "token";
        return Response.json({
          meta: isQuoteToken
            ? { base: { address: USDC_MINT }, quote: { address: SOL_MINT } }
            : { base: { address: SOL_MINT }, quote: { address: USDC_MINT } },
          data: {
            attributes: {
              ohlcv_list: isQuoteToken
                ? bars91.map(([t]) => [t, 1, 1, 1, 1, 500_000])
                : isPair
                  ? bars91
                  : bars91,
            },
          },
        });
      }),
    );

    const ohlcv = await gecko.fetchPoolOhlcv90d(poolAddr, {
      address: poolAddr,
      baseMint: SOL_MINT,
      quoteMint: USDC_MINT,
    });
    expect(ohlcv.unavailableReason).toBeUndefined();
    expect(ohlcv.candles).toHaveLength(91);

    const replay = await fetchLpReplay(pool, midnight + 60_000, 90);
    expect(replay.source).toBe("geckoterminal-public");
    expect(replay.candles).toHaveLength(91);

    // At 00:10:00 UTC (600_000ms >= 10 min grace): MUST reject as stale-history!
    vi.setSystemTime(midnight + 600_000);
    const expiredOhlcv = await gecko.fetchPoolOhlcv90d(poolAddr, {
      address: poolAddr,
      baseMint: SOL_MINT,
      quoteMint: USDC_MINT,
    });
    expect(expiredOhlcv.unavailableReason).toBe("stale-history");

    const expiredReplay = await fetchLpReplay(pool, midnight + 600_000, 90);
    expect(expiredReplay.source).toBe("stale-history");
  });
});

describe("Batch 5 · N04: Kamino negative-cache backoff starts when slow RPC failure finishes", () => {
  it("coalesces immediate retry after a 5.6s metrics-only failure without shifting observedAt", async () => {
    const T = Date.UTC(2030, 5, 3, 10, 0, 0);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T);
    vi.stubEnv("SOLANA_RPC_URL", "https://rpc.kamino-n04.invalid");

    const deposit = { reserve: pubkey(1, 606), liquidityTokenMint: SOL_MINT, maxLtv: "0.65", borrowApy: "0.01" };
    const loan = { reserve: pubkey(2, 606), liquidityTokenMint: USDC_MINT, maxLtv: "0.80", borrowApy: "0.04" };

    let metricsCalls = 0;
    let rpcCalls = 0;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (!init?.body) {
          metricsCalls += 1;
          // Directory takes 400ms
          vi.setSystemTime(Date.now() + 400);
          return Response.json([deposit, loan]);
        }
        rpcCalls += 1;
        // Each RPC takes 2.6s and returns mismatched length
        vi.setSystemTime(Date.now() + 2_600);
        return Response.json({ result: { context: { slot: 300_000_000 }, value: [] } });
      }),
    );

    const first = await kaminoReference("SOL");
    expect(first.rpc).toBeNull();
    // ObservedAt was captured right after 400ms directory read (T + 400), total duration 5.6s (T + 5600)
    expect(first.observedAt).toBe(T + 400);
    expect(Date.now()).toBe(T + 5_600);
    expect(metricsCalls).toBe(1);
    expect(rpcCalls).toBe(2);

    // Immediate call at T + 5.6s MUST hit negative cache (backoff is 5s from completion T + 5.6s -> T + 10.6s)!
    const second = await kaminoReference("SOL");
    expect(second).toBe(first);
    expect(second.observedAt).toBe(T + 400);
    expect(metricsCalls).toBe(1);
    expect(rpcCalls).toBe(2);

    // At T + 10.6s (5s after completion): negative cache expires and retries cleanly!
    vi.setSystemTime(T + 10_600);
    const third = await kaminoReference("SOL");
    expect(third).not.toBe(first);
    expect(metricsCalls).toBe(2);
    expect(rpcCalls).toBe(4);
  });
});
