import { afterEach, describe, expect, it, vi } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { readTicketQuote, ticketParams } from "@/lib/ticket-quote";
import {
  MSOL_MINT,
  PAXG_SOLANA_MINT,
  SOL_MINT,
  TOKEN_PROGRAM_ID,
  USDC_MINT,
} from "@/lib/solana-assets";
import { compileStrategyIR } from "@/lib/strategy-ir/compiler";
import { executionBinding, executionIssue } from "@/lib/strategy-ir/execution-availability";
import { compileLossBudgetStrategy } from "@/lib/strategy-ir/legs/loss-budget";
import { recompileGenUiSpecForLocale } from "@/lib/strategy-ir/recompile";
import type { StrategyIR } from "@/lib/strategy-ir/schema";
import type { SolanaPool } from "@/lib/types";
import { solAuditFixture } from "./helpers/token-audit-fixture";
import { valueBisonInventory } from "@/lib/market-risk/bison-reserves";
import { matchRoute, sellExposure } from "@/lib/market-risk/route-exposure";
import { BISON_SOL_USDC } from "@/lib/market-risk/policy";
import { marketRead } from "@/lib/market-risk/query";
import { DAY_SEC } from "@/lib/market-risk/closed-candles";

const SOL_POOL_ADDR = "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE";
const PAXG_POOL_ADDR = "PaxgPoo111111111111111111111111111111111111";

function makePool(overrides: Partial<SolanaPool> = {}, now = Date.now()): SolanaPool {
  const baseMint = overrides.baseMint ?? SOL_MINT;
  const quoteMint = overrides.quoteMint ?? USDC_MINT;
  const address = overrides.address ?? SOL_POOL_ADDR;
  return {
    address,
    name: `${overrides.baseSymbol ?? "SOL"} / ${overrides.quoteSymbol ?? "USDC"} 0.04%`,
    baseSymbol: overrides.baseSymbol ?? "SOL",
    quoteSymbol: overrides.quoteSymbol ?? "USDC",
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
    observation: { source: "coingecko-pro", observedAt: now },
    clmmObservation: {
      source: "solana-rpc",
      venue: "orca",
      address,
      baseMint,
      quoteMint,
      slot: 300_000_000,
      observedAt: now,
    },
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Batch 4 · B15: server clock validation, missing Date, and proxy Age", () => {
  const T = Date.UTC(2026, 11, 15, 10, 0, 0);
  const query = ticketParams(
    { inputMint: USDC_MINT, outputMint: SOL_MINT, amountRaw: "1000000000", slippageBps: 50 },
    6,
    9,
    50_000_000,
    25,
  );

  it("rejects a future server timestamp (Date=T, observedAt=T+2s) even when client clock is T+5s", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T + 5_000);
    const pool = makePool({}, T);
    const { quote } = solAuditFixture(pool, 1000, T + 2_000);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          { quote, fetchedAt: new Date(T + 2_000).toISOString() },
          { headers: { Date: new Date(T).toUTCString() } },
        ),
      ),
    );
    await expect(readTicketQuote(query, new AbortController().signal)).rejects.toThrow(/timestamp|future|clock/i);
  });

  it("rejects a 23s-old quote when Date header and server time anchor are missing (client 5s slow)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // Real time is T + 23s; client is 5s slow -> client thinks now = T + 18s (18s <= 20s!)
    vi.setSystemTime(T + 18_000);
    const pool = makePool({}, T);
    const { quote } = solAuditFixture(pool, 1000, T);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({ quote, fetchedAt: new Date(T).toISOString() }),
      ),
    );
    await expect(readTicketQuote(query, new AbortController().signal)).rejects.toThrow(/timestamp|anchor|date/i);
  });

  it("accounts for HTTP Age header once (Date=T, Age=25, observedAt=T, client slow 30s) and rejects expired quote", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T - 30_000);
    const pool = makePool({}, T);
    const { quote } = solAuditFixture(pool, 1000, T);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          { quote, fetchedAt: new Date(T).toISOString() },
          { headers: { Date: new Date(T).toUTCString(), Age: "25" } },
        ),
      ),
    );
    await expect(readTicketQuote(query, new AbortController().signal)).rejects.toThrow(/timestamp|stale|expired/i);
  });
});

describe("Batch 4 · B17: quote & risk timestamps and fields are bound in executionBinding", () => {
  it("detects edited market.jupiter.quote.observedAt / fetchedAt in a serialized snapshot and refuses execution & EN->VI recompile", () => {
    const T = Date.UTC(2026, 11, 15, 10, 0, 0);
    const pool = makePool({}, T);
    const { evidence } = solAuditFixture(pool, 1000, T);
    const ir: StrategyIR = {
      mode: "token-audit",
      locale: "en",
      capital: { amount: 1000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -30, maxPct: 50 },
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [{ id: "spot_main", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 100 } }],
    };

    const { spec } = compileStrategyIR(ir, evidence, { now: T });
    expect(executionIssue(spec, pool, T)).toBeUndefined();
    expect(executionIssue(spec, pool, T + 40_000)).toBe("stale");

    // Tamper ONLY jupiter timestamps to T + 40s without changing binding string
    const tampered = JSON.parse(JSON.stringify(spec));
    tampered.strategySource.market.jupiter.quote.observedAt = T + 40_000;
    tampered.strategySource.market.jupiter.fetchedAt = new Date(T + 40_000).toISOString();

    expect(tampered.strategySource.executionBinding).not.toBe(executionBinding(tampered));
    expect(executionIssue(tampered, pool, T + 40_000)).toBe("coverage");

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T + 40_000);
    const recompiled = recompileGenUiSpecForLocale(tampered, "vi");
    expect(recompiled.recompiled).toBe(false);

    // Variant: set to T + 100s and check at T + 100.001s
    const futureTampered = JSON.parse(JSON.stringify(spec));
    futureTampered.strategySource.market.jupiter.quote.observedAt = T + 100_000;
    futureTampered.strategySource.market.jupiter.fetchedAt = new Date(T + 100_000).toISOString();
    expect(executionIssue(futureTampered, pool, T + 100_001)).toBe("coverage");
  });
});

describe("Batch 4 · B18: locale switch cannot alter mints, formulas, or accept future nested multiPoolScan timestamps", () => {
  function buildLossBudgetSpec(T: number) {
    const solPool = makePool({}, T);
    const paxgPool = makePool({
      address: PAXG_POOL_ADDR,
      baseSymbol: "PAXG",
      baseMint: PAXG_SOLANA_MINT,
      priceUsd: 2700,
    }, T);
    const ir: StrategyIR = {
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
    const scan = {
      primaryCrypto: {
        pool: solPool,
        category: "crypto-major" as const,
        sigmaAnnualPct: 70,
        maxDrawdown90dPct: -25,
        smoothAprWidePct: 18,
        smoothAprMidPct: 24,
        smoothAprTightPct: 30,
      },
      secondaryCrypto: null,
      goldRwa: {
        pool: paxgPool,
        category: "rwa-gold" as const,
        sigmaAnnualPct: 15,
        maxDrawdown90dPct: -5,
        smoothAprWidePct: 0,
        smoothAprMidPct: 0,
        smoothAprTightPct: 0,
      },
      equityRwa: null,
      scannedCount: 2,
      filteredOutCount: 0,
      jupiterSlippagePct: 0.1,
      solCandles90d: [],
      goldCandles90d: [],
      ohlcvSource: "coingecko-pro" as const,
    };
    const { spec } = compileLossBudgetStrategy({
      ir,
      scan,
      primary: { symbol: "SOL", mint: SOL_MINT, priceUsd: 100, poolAddress: solPool.address, pool: solPool },
      evidence: {
        primaryPool: solPool,
        pools: [solPool, paxgPool],
        risk: null,
        jupiter: null,
        volatility: null,
        multiPoolScan: scan,
      },
      now: T,
    });
    return { spec, solPool, paxgPool };
  }

  it("blocks mutated multiPoolScan goldRwa mint, future nested observedAt, and mutated smoothAprMidPct", () => {
    const T = Date.UTC(2026, 11, 15, 10, 0, 0);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T);
    const { spec, solPool } = buildLossBudgetSpec(T);
    expect(executionIssue(spec, solPool, T)).toBeUndefined();

    // Control: valid EN -> VI recompile preserves exact mints and formulas
    const cleanVi = recompileGenUiSpecForLocale(spec, "vi");
    expect(cleanVi.recompiled).toBe(true);
    expect(cleanVi.spec.executionSteps?.find((s) => s.id === "step_gold_shield")?.outputMint).toBe(PAXG_SOLANA_MINT);
    expect(executionIssue(cleanVi.spec, solPool, T)).toBeUndefined();

    // Variant 1: Tamper ONLY nested goldRwa.pool.baseMint -> MSOL_MINT
    const badMint = JSON.parse(JSON.stringify(spec));
    badMint.strategySource.market.multiPoolScan.goldRwa.pool.baseMint = MSOL_MINT;
    expect(executionIssue(badMint, solPool, T)).toBe("coverage");
    const resBadMint = recompileGenUiSpecForLocale(badMint, "vi");
    expect(resBadMint.recompiled).toBe(false);
    expect(resBadMint.spec.executionSteps?.find((s) => s.id === "step_gold_shield")?.outputMint).not.toBe(MSOL_MINT);

    // Variant 2: Tamper nested goldRwa.pool.observation.observedAt -> tomorrow
    const futureObs = JSON.parse(JSON.stringify(spec));
    futureObs.strategySource.market.multiPoolScan.goldRwa.pool.observation.observedAt = T + 86_400_000;
    expect(executionIssue(futureObs, solPool, T)).toBe("coverage");
    expect(recompileGenUiSpecForLocale(futureObs, "vi").recompiled).toBe(false);

    // Variant 3: Tamper primaryCrypto.smoothAprMidPct -> 900
    const badApr = JSON.parse(JSON.stringify(spec));
    badApr.strategySource.market.multiPoolScan.primaryCrypto.smoothAprMidPct = 900;
    expect(executionIssue(badApr, solPool, T)).toBe("coverage");
    expect(recompileGenUiSpecForLocale(badApr, "vi").recompiled).toBe(false);
  });
});

describe("Batch 4 · M06: Bison reserve USDC price expiry (900s) is rechecked at point of use", () => {
  it("invalidates a Bison estimate in matchRoute & sellExposure once usdcAt exceeds 900s", () => {
    const T = Date.UTC(2026, 11, 15, 10, 0, 0);
    const inventory = { slot: 52, sol: "10", usdc: "1000" };
    const pricePayload = {
      [SOL_MINT]: { usd: 100, last_updated_at: Math.floor(T / 1000) },
      [USDC_MINT]: { usd: 1, last_updated_at: Math.floor((T - 899_000) / 1000) },
    };

    const valuedAtT = valueBisonInventory(inventory, pricePayload, T, T);
    expect(valuedAtT).not.toBeNull();
    expect(valuedAtT!.reserve).toBe(2000);
    // At T + 2s, fresh valuation fails because usdcAt is 901s old (> 900s)
    expect(valueBisonInventory(inventory, pricePayload, T, T + 2_000)).toBeNull();

    // Using the object captured at T inside matchRoute / sellExposure at T + 2s MUST also reject!
    const hop = {
      ammKey: BISON_SOL_USDC,
      inputMint: SOL_MINT,
      outputMint: USDC_MINT,
      dexLabel: "BisonFi",
      inAmount: "100000000",
      outAmount: "10000000",
    };
    const row = {
      entry: {
        inputMint: USDC_MINT,
        outputMint: SOL_MINT,
        inAmount: "10000000",
        outAmount: "100000000",
        routePlan: [hop],
      },
      exit: {
        returnedRaw: "10000000",
        routePlan: [hop],
      },
    };

    // Valid at T (899s old)
    const matchedAtT = matchRoute([hop], [valuedAtT!], T);
    expect(sellExposure(row, matchedAtT, true)).toMatchObject({ complete: true });

    // Expired at T + 2s (901s old)
    const matchedLater = matchRoute([hop], [valuedAtT!], T + 2_000);
    const expLater = sellExposure(row, matchedLater, true);
    expect(expLater?.complete).toBe(false);
    expect(expLater?.peak).toBeNull();
    // Silence unused imports check if any
    expect(TOKEN_PROGRAM_ID).toBeTruthy();
    expect(getAssociatedTokenAddressSync(new PublicKey(SOL_MINT), new PublicKey(BISON_SOL_USDC), true)).toBeTruthy();
  });
});

describe("Batch 4 · M07: marketRead validates history.through against server UTC day before normalization", () => {
  it("rejects unclosed next-UTC-day through when Date, client, and observedAt are all 23:59:50 UTC", async () => {
    const obsAt = Date.UTC(2030, 1, 1, 23, 59, 50);
    const tomorrowUtc = Date.UTC(2030, 1, 2, 0, 0, 0) / 1000;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(obsAt);

    const bars = Array.from({ length: 90 }, (_, i) => ({
      time: tomorrowUtc - (90 - i) * DAY_SEC,
      low: 100,
      high: 160,
      close: 130,
    }));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          {
            pool: { address: SOL_POOL_ADDR, base: SOL_MINT, quote: USDC_MINT, price: 100, observedAt: obsAt },
            history: { observedAt: obsAt, through: tomorrowUtc, source: "coingecko-pro", bars, pairs: 89, sigma: 0 },
          },
          { headers: { Date: new Date(obsAt).toUTCString() } },
        ),
      ),
    );

    const data = await marketRead<{ pool: unknown; history: unknown }>("thresholds", {
      pool: SOL_POOL_ADDR,
      mint: SOL_MINT,
      quote: USDC_MINT,
    }).queryFn({ signal: new AbortController().signal });
    expect(data.history).toBeNull();
  });
});
