import { Reserve } from "@kamino-finance/klend-sdk/dist/@codegen/klend/accounts/Reserve";
import { PublicKey } from "@solana/web3.js";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as simulate } from "@/app/api/protocol-simulate/route";
import { GET as poolFull } from "@/app/api/terminal/pool-full/route";
import { POST as plan } from "@/app/api/whiteboard-plan/route";
import { normalizePoolFullPayload } from "@/components/terminal/usePoolFull";
import type { TerminalPoolDetail } from "@/terminal/types";
import * as agent from "../agent-genui";
import { normalizeObservedAtDeep, normalizeServerTimestamp, parseHttpDateMs } from "../clock-skew";
import * as gecko from "../coingecko";
import { parseAndNormalizeGenUiAppSpec } from "../genui-engine";
import { AgentToolRunner, poolMetadataCache } from "../genui/tools";
import { DEFAULT_SOLANA_RPC_FALLBACKS } from "../jupiter-simulate";
import { bisonReserveEstimate, valueBisonInventory } from "../market-risk/bison-reserves";
import { DAY_SEC, FOUR_HOURS_SEC } from "../market-risk/closed-candles";
import { kaminoReference } from "../market-risk/kamino-reference";
import { liquidityPage } from "../market-risk/liquidity-flow";
import { parsePool } from "../market-risk/observations";
import { fresh } from "../market-risk/policy";
import { marketRead } from "../market-risk/query";
import { sampleTrades } from "../market-risk/tape";
import { PROTOCOL_PROGRAM_IDS } from "../protocol-simulate";
import { KAMINO_MAIN_MARKET_ADDRESS } from "../protocol-tx/rpc";
import { resetRateLimitStore } from "../rate-limit";
import { isRpcBackedOff, recordRpcFailure } from "../rpc-backoff";
import { KNOWN_SYMBOL_MINTS, SOL_MINT, USDC_MINT } from "../solana-assets";
import * as onchain from "../solana-onchain";
import { compileStrategyIR } from "../strategy-ir/compiler";
import { fetchEvidenceForStrategyIR } from "../strategy-ir/evidence-fetcher";
import { executionIssue, projectionReason } from "../strategy-ir/execution-availability";
import { buildStrategySourceSnapshot, resolvePrimaryAssetBinding } from "../strategy-ir/plan-helpers";
import { recompileGenUiSpecForLocale } from "../strategy-ir/recompile";
import type { StrategyIR } from "../strategy-ir/schema";
import { validateStrategyIR } from "../strategy-ir/validator";
import { plannerBuyQuote, readTicketQuote, ticketParams } from "../ticket-quote";
import type { SolanaPool } from "../types";
import { JITOSOL_POOL, PAXG_POOL, SOL_POOL } from "./helpers/pbt-strategy-ir-arbs";
import { solAuditFixture } from "./helpers/token-audit-fixture";

const at = Date.UTC(2030, 0, 2);
const client = at - 5_000;
const headers = { Date: new Date(at).toUTCString() };
const signal = new AbortController().signal;
const address = "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE";
const observation = { source: "coingecko-pro" as const, observedAt: at };
const pool: SolanaPool = {
  ...SOL_POOL, address, observation, quotePriceUsd: 0.99986,
  clmmObservation: { source: "solana-rpc", venue: "orca", address, baseMint: SOL_MINT,
    quoteMint: USDC_MINT, observedAt: at, slot: 44 },
};
const gold = { ...PAXG_POOL, observation };
const funding = { source: "wallet", weightPct: 100 } as const;
const strategy = validateStrategyIR({
  mode: "strategy", locale: "en", capital: { symbol: "USDC", denomination: "usd", amount: 1000 },
  legs: [{ kind: "spot", id: "buy", asset: "SOL", funding }], horizonDays: 30,
}).ir!;
const lossBudget = { ...strategy, legs: [], maxLossUsd: 100 };
const lp = { kind: "clmm-lp", id: "lp", baseAsset: "SOL", quoteAsset: "USDC",
  lowerPct: 15, upperPct: 15, dex: "meteora", funding } as const;
const evidence = (primaryPool = pool) => ({
  primaryPool, pools: [primaryPool, gold], risk: null, jupiter: null, volatility: null,
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(at);
  vi.stubEnv("COINGECKO_API_TIER", "public");
  vi.stubEnv("SOLANA_RPC_URL", "");
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("Unexpected network request"); }));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  poolMetadataCache.clear();
  gecko.clearCoinGeckoCachesForTest();
  resetRateLimitStore();
});

describe("HTTP receipt clocks", () => {
  it("translates only bounded positive skew and allows truncation only for HTTP Date", () => {
    expect(parseHttpDateMs(new Response(null, { headers }))).toBe(at);
    expect(parseHttpDateMs(new Response())).toBeNull();
    expect(parseHttpDateMs(new Response(null, { headers: { date: "invalid" } }))).toBeNull();
    expect(normalizeServerTimestamp(at - 3_000, at, client)).toBe(client - 3_000);
    expect(normalizeServerTimestamp(at + 1, at, client)).toBe(at + 1);
    expect(normalizeServerTimestamp(at + 600, at, client, true)).toBe(client);
    expect(normalizeServerTimestamp(at + 999, at, client, true)).toBe(client);
    expect(normalizeServerTimestamp(at + 1_000, at, client, true)).toBe(at + 1_000);
    expect(normalizeServerTimestamp(at, at, at - 30_000)).toBe(at - 30_000);
    expect(normalizeServerTimestamp(at, at, at - 30_001)).toBe(at);
    expect(normalizeServerTimestamp(at, at, at + 1)).toBe(at);
    for (const invalid of [0, -1, NaN, Infinity]) {
      expect(normalizeServerTimestamp(invalid, at, client)).toBe(invalid);
      expect(normalizeServerTimestamp(at, invalid, client)).toBe(at);
    }
  });

  it("copies only JSON containers and preserves non-observation fields and null prototypes", async () => {
    const child = Object.assign(Object.create(null), { observedAt: at - 250 });
    const original = { child, date: new Date(at), slot: at, through: at, quotes: [{ observedAt: "unknown" }] };
    expect(normalizeObservedAtDeep(original, null, client)).toBe(original);
    const copy = normalizeObservedAtDeep(original, at, client);
    expect(copy.child).not.toBe(child);
    expect(Object.getPrototypeOf(copy.child)).toBeNull();
    expect(copy.date).toBe(original.date);
    expect(copy.quotes).not.toBe(original.quotes);
    expect(child.observedAt).toBe(at - 250);
    vi.setSystemTime(client);
    vi.stubGlobal("fetch", async () => Response.json([{ ...original, observedAt: at + 850 }], { headers }));
    const result = await marketRead("routes", {}).queryFn({ signal });
    expect(result).toMatchObject([{ observedAt: client, child: { observedAt: client - 250 },
      slot: at, through: at, quotes: [{ observedAt: "unknown" }] }]);
  });

  it("checks quote equality before translation and still enforces the original 20s lifetime", async () => {
    vi.setSystemTime(client);
    const query = ticketParams({ inputMint: USDC_MINT, outputMint: SOL_MINT, amountRaw: "1000000000", slippageBps: 50 },
      6, 9, pool.reserveUsd, 25);
    const read = (observedAt: number, fetchedAt = observedAt, dated = true) => {
      const { quote } = solAuditFixture(pool, 1000, observedAt);
      vi.stubGlobal("fetch", async () => Response.json({ quote, fetchedAt: new Date(fetchedAt).toISOString() },
        dated ? { headers } : {}));
      return readTicketQuote(query, signal);
    };
    expect(await read(at + 600)).toMatchObject({ observedAt: client, receivedAt: client });
    expect((await read(at - 20_000)).observedAt).toBe(client - 20_000);
    await expect(read(at - 20_001)).rejects.toThrow(/timestamp/);
    await expect(read(at + 1_000)).rejects.toThrow(/timestamp/);
    await expect(read(at, at + 1)).rejects.toThrow(/timestamp/);
    await expect(read(at, at, false)).rejects.toThrow(/timestamp/);
  });

  it("preserves the different ages of pool, account and fee observations without mutating the response", () => {
    const detail = {
      observation: { ...observation, observedAt: at - 90_000 },
      clmmObservation: { ...pool.clmmObservation, observedAt: at + 800 },
      feeObservation: { source: "pool-field", observedAt: at - 12_000 },
    } as TerminalPoolDetail;
    const json = { poolDetail: detail, fetchedAt: new Date(at - 90_000).toISOString(), stale: false };
    const copy = normalizePoolFullPayload(json, at, client);
    expect(copy.poolDetail).not.toBe(detail);
    expect(copy.poolDetail.observation?.observedAt).toBe(client - 90_000);
    expect(copy.poolDetail.clmmObservation).toMatchObject({ observedAt: client, slot: 44 });
    expect(copy.poolDetail.feeObservation?.observedAt).toBe(client - 12_000);
    expect(detail.observation?.observedAt).toBe(at - 90_000);
    expect(normalizePoolFullPayload(json, null, client)).toEqual(json);
    expect(fresh(copy.poolDetail.observation!.observedAt, client + 30_000)).toBe(false);
  });
});

describe("strategy pricing and translation", () => {
  it.each([0.99986, 0.99864, 1.0049, 0.9949, 1.0051, 0.72, 1.04])(
    "gates both strategy compilers at the observed USDC price of %s", quotePriceUsd => {
      const live = { ...pool, quotePriceUsd };
      const expected = quotePriceUsd < 0.995 || quotePriceUsd > 1.005 ? "funding" : undefined;
      for (const ir of [strategy, lossBudget]) {
        const { spec } = compileStrategyIR(ir, evidence(live));
        expect(spec.projectionOnly).toBe(expected);
        expect(spec.executionSteps?.length).toBeGreaterThan(0);
        expect(executionIssue(spec, live)).toBe(expected);
        expect(spec.notes).toContain(String(quotePriceUsd));
      }
    },
  );

  it("keeps the Meteora balanced plan projection-only until the account matches the venue", () => {
    const unverified = { ...pool, dexId: "meteora_dlmm" };
    const blocked = compileStrategyIR(lossBudget, evidence(unverified)).spec;
    expect(blocked.projectionOnly).toBe("venue");
    expect(blocked.executionSteps).toEqual([]);
    expect(blocked.swapTargetPoolAddress).toBeUndefined();
    expect(executionIssue(blocked, unverified)).toBe("venue");
    const verified = { ...unverified, clmmObservation: { ...pool.clmmObservation!, venue: "meteora" as const } };
    const { spec } = compileStrategyIR(lossBudget, evidence(verified));
    expect(executionIssue(spec, verified)).toBeUndefined();
    expect(spec.executionSteps?.find(s => s.action === "lp")).toMatchObject({
      protocol: "meteora", poolAddress: address, title: expect.stringContaining("Meteora DLMM"),
      deepLinkUrl: "https://app.meteora.ag/dlmm",
    });
  });

  it.each([["spot", strategy], ["loss budget", lossBudget]] as const)("translates an expired %s plan both ways without making it executable", (_label, ir) => {
    const compiled = compileStrategyIR(ir, evidence()).spec;
    const saved = parseAndNormalizeGenUiAppSpec(JSON.parse(JSON.stringify(compiled)))!;
    const market = structuredClone(saved.strategySource!.market);
    vi.setSystemTime(at + 180_000);
    expect(executionIssue(saved, pool)).toBe("stale");
    const viPlan = recompileGenUiSpecForLocale(saved, "vi");
    expect(viPlan.recompiled).toBe(true);
    expect(viPlan.spec.strategySource?.compiledLocale).toBe("vi");
    expect(viPlan.spec.inputs[0].label).not.toBe(saved.inputs[0].label);
    const enPlan = recompileGenUiSpecForLocale(viPlan.spec, "en");
    expect(enPlan.recompiled).toBe(true);
    for (const spec of [viPlan.spec, enPlan.spec]) {
      expect(spec.strategySource?.market).toEqual(market);
      expect(spec.projectionOnly).toBe(saved.projectionOnly);
      expect(executionIssue(spec, pool, at)).toBeUndefined();
      expect(executionIssue(spec, pool)).toBe("stale");
    }
  });

  it("keeps the quote-derived slippage after 30s while the entry stays expired", () => {
    const ir = { ...strategy, mode: "token-audit" } as const;
    const marketPool = { ...pool, observation: { ...observation, observedAt: at - 10_000 } };
    const audit = solAuditFixture(marketPool, ir.capital.amount, at);
    const saved = compileStrategyIR(ir, audit.evidence).spec;
    expect(executionIssue(saved, marketPool, at + 29_999)).toBeUndefined();
    vi.setSystemTime(at + 31_000);
    const translated = recompileGenUiSpecForLocale(saved, "vi");
    expect(translated.recompiled).toBe(true);
    expect(translated.spec.inputs.find(i => i.key === "slippagePct")?.defaultValue).toBe(0.2);
    expect(translated.spec.strategySource?.market.jupiter).toMatchObject({ quote: { observedAt: at } });
    expect(executionIssue(translated.spec, marketPool)).toBe("stale");
  });

  it("retains funding locks and refuses future observations and truncated steps", () => {
    const locked = compileStrategyIR(strategy, evidence({ ...pool, quotePriceUsd: 0.72 })).spec;
    vi.setSystemTime(at + 120_001);
    const translated = recompileGenUiSpecForLocale(locked, "vi");
    expect(translated.recompiled).toBe(true);
    expect(translated.spec.projectionOnly).toBe("funding");

    const saved = compileStrategyIR(strategy, evidence(), { now: at }).spec;
    expect(recompileGenUiSpecForLocale({ ...saved, executionSteps: [] }, "vi").recompiled).toBe(false);
    vi.setSystemTime(at - 1);
    expect(projectionReason(saved)).toBe("stale");
    expect(recompileGenUiSpecForLocale(saved, "vi").recompiled).toBe(false);
    vi.setSystemTime(at);
    for (const market of [{ jupiter: { quote: { observedAt: at + 1 } } },
      { jupiterByMint: { [SOL_MINT]: { quote: { observedAt: at + 1 } } } }]) {
      const changed = structuredClone(saved);
      Object.assign(changed.strategySource!.market, market);
      expect(recompileGenUiSpecForLocale(changed, "vi").recompiled).toBe(false);
    }
  });
});

describe("LP discovery and saved market coverage", () => {
  const venuePool = { ...pool, address: "meteora", baseSymbol: "WSOL", dexId: "meteora_dlmm",
    clmmObservation: { ...pool.clmmObservation!, address: "meteora", venue: "meteora" as const } };

  it("searches once for missing venues without replacing the chart, then binds the matching account", async () => {
    const runner = new AgentToolRunner();
    const pinned = { ...pool, baseSymbol: "WSOL" };
    const search = vi.spyOn(runner, "searchCoinGeckoPools").mockImplementation(async () => {
      runner.evidence.pools.push(venuePool);
      return {};
    });
    const ir: StrategyIR = { ...strategy, legs: [lp, { ...lp, id: "next", dex: "raydium" }] };
    const selected = await fetchEvidenceForStrategyIR({ ir, runner, activePoolMeta: pinned, resolvedBoardPools: [] });
    expect(search).toHaveBeenCalledExactlyOnceWith({ query: "SOL", preset: "top-solana" });
    expect(selected).toBe(pinned);
    const { spec } = compileStrategyIR({ ...strategy, legs: [lp] }, runner.evidence);
    expect(spec.executionSteps?.find(s => s.action === "lp")?.poolAddress).toBe(venuePool.address);
    expect(executionIssue(spec, pinned)).toBeUndefined();
  });

  it("reserves explicit LP venues and one pool per canonical asset before backfilling 12 slots", () => {
    const ir: StrategyIR = { ...strategy, legs: [lp,
      { kind: "spot", id: "gold", asset: "PAXG", funding },
      { kind: "spot", id: "lst", asset: "jitoSOL", funding }] };
    const alternates = Array.from({ length: 12 }, (_, i) => ({ ...pool, address: "sol-" + i }));
    const data = { ...evidence(), pools: [...alternates, venuePool, gold, { ...JITOSOL_POOL, address: "other" }],
      poolsByMint: { [JITOSOL_POOL.baseMint]: JITOSOL_POOL } };
    const saved = buildStrategySourceSnapshot({ ir, compiledLocale: "en", evidence: data,
      primary: resolvePrimaryAssetBinding(ir, data) });
    const addresses = (saved.market.pools as SolanaPool[]).map(p => p.address);
    expect(addresses).toHaveLength(12);
    expect(new Set(addresses).size).toBe(12);
    expect(addresses.slice(0, 2)).toEqual([address, venuePool.address]);
    expect(addresses).toContain(gold.address);
    expect(addresses).toContain(JITOSOL_POOL.address);
  });

  it("selects the active replay pool only when both mints are unambiguous", async () => {
    const runner = new AgentToolRunner();
    const ir: StrategyIR = { ...strategy, legs: [lp], wantsBacktest90d: true };
    const inactive = { ...pool, address: "inactive", buys24h: 0, sells24h: 0, volume24hUsd: 0 };
    const replay = vi.spyOn(runner, "loadLpReplay").mockResolvedValue(undefined);
    vi.spyOn(runner, "searchCoinGeckoPools").mockResolvedValue({});
    runner.evidence.pools = [inactive, pool];
    const args = { ir, runner, activePoolMeta: null, resolvedBoardPools: [] };
    expect(await fetchEvidenceForStrategyIR(args)).toBe(pool);
    expect(replay).toHaveBeenCalledExactlyOnceWith(pool, undefined);
    for (const side of ["base", "quote"] as const) {
      const symbol = side === "base" ? "baseSymbol" : "quoteSymbol";
      const mint = side === "base" ? "baseMint" : "quoteMint";
      const legAsset = side === "base" ? "baseAsset" : "quoteAsset";
      runner.evidence.pools = [{ ...pool, [symbol]: "TEST" }, { ...inactive, [symbol]: "TEST", [mint]: gold.baseMint }];
      await expect(fetchEvidenceForStrategyIR({ ...args, ir: { ...ir, legs: [{ ...lp, [legAsset]: "TEST" }] } }))
        .rejects.toThrow(/TEST/);
    }
    expect(replay).toHaveBeenCalledTimes(1);
  });
});

const poolData = {
  id: "solana_" + address, type: "pool",
  attributes: { address, name: "SOL / USDC", base_token_price_usd: "100", reserve_in_usd: "500000",
    pool_created_at: "2025-01-01T00:00:00Z" },
  relationships: { base_token: { data: { id: "solana_" + SOL_MINT } },
    quote_token: { data: { id: "solana_" + USDC_MINT } }, dex: { data: { id: "pumpswap" } } },
};

describe("observation ages and cache limits", () => {
  it("does not extend pool metadata beyond 115s from the observation or 90s from insertion", () => {
    poolMetadataCache.set("old", { ...pool, observation: { ...observation, observedAt: at - 115_000 } });
    expect(poolMetadataCache.size).toBe(0);
    poolMetadataCache.set("cached", { ...pool, observation: { ...observation, observedAt: at - 59_000 } });
    poolMetadataCache.set("current", pool);
    vi.setSystemTime(at + 55_999);
    expect(poolMetadataCache.has("cached")).toBe(true);
    vi.setSystemTime(at + 56_000);
    expect(poolMetadataCache.has("cached")).toBe(false);
    vi.setSystemTime(at + 89_999);
    expect(poolMetadataCache.get("current")).toBe(pool);
    vi.setSystemTime(at + 90_000);
    expect(poolMetadataCache.size).toBe(0);
  });

  it("stops serving a cached pool detail at age 110s and never re-caches the expired snapshot", async () => {
    const fetchedAt = new Date(at - 108_000).toISOString();
    const snapshot = vi.spyOn(gecko, "freshPoolSnapshot").mockReturnValue({
      source: "coingecko-pro", json: { data: poolData, included: [] }, fetchedAt,
    });
    vi.spyOn(gecko, "fetchRawTokenInfo").mockResolvedValue({ ...observation, json: {} });
    const read = () => poolFull(new NextRequest("http://localhost/api/terminal/pool-full?pool=" + address));
    const first = await read();
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("public, s-maxage=15, max-age=10");
    vi.setSystemTime(at + 1_999);
    expect(await (await read()).json()).toMatchObject({ fetchedAt, stale: false });
    expect(snapshot).toHaveBeenCalledTimes(1);
    vi.setSystemTime(at + 2_000);
    await read();
    await read();
    expect(snapshot).toHaveBeenCalledTimes(3);
  });

  it("allows up to 15s of validator clock skew only on block times, preserving event order", () => {
    const market = parsePool(poolData, observation)!;
    const trades = (offset: number) => sampleTrades({ ...observation, json: { data: [{ id: "t", attributes: {
      kind: "buy", from_token_address: USDC_MINT, to_token_address: SOL_MINT, volume_in_usd: 50,
      block_timestamp: new Date(at + offset).toISOString(),
    } }] } }, market, 500000);
    const events = (...offsets: number[]) => liquidityPage({ ...observation, json: {
      meta: { next_cursor: null }, data: offsets.map((offset, i) => ({ id: String(i), attributes: {
        kind: "add", tx_hash: "tx" + i, base_token_address: SOL_MINT, quote_token_address: USDC_MINT,
        block_timestamp: new Date(at + offset).toISOString(), volume_in_usd: 10,
      } })),
    } }, market);
    expect(trades(15_000)).toMatchObject({ observedAt: at, first: at + 15_000, last: at + 15_000 });
    expect(trades(15_001)).toBeNull();
    expect(events(15_000, 15_000, -500)?.hour?.added).toBe(30);
    expect(events(15_001)).toBeNull();
    expect(events(1_000, 1_001)).toBeNull();
    expect(fresh(at + 1, at)).toBe(false);
  });

  it("allows an older USDC mark while keeping the SOL price and RPC time strict", () => {
    const value = (solAge: number, usdcAge: number, rpcAge = 0) => valueBisonInventory(
      { slot: 44, sol: "2", usdc: "100" },
      { [SOL_MINT]: { usd: 100, last_updated_at: at / 1000 - solAge },
        [USDC_MINT]: { usd: 0.998, last_updated_at: at / 1000 - usdcAge } }, at - rpcAge * 1000, at);
    expect(value(10, 300)).toMatchObject({ observedAt: at - 10_000, reserve: 299.8,
      estimate: { usdcAt: at - 300_000 } });
    expect(value(1, 899, 119)?.observedAt).toBe(at - 119_000);
    for (const result of [value(120, 1), value(1, 1, 120), value(1, 900), value(1, -1)]) expect(result).toBeNull();
  });

  it("coalesces a failed Bison read and retries it after five seconds", async () => {
    vi.stubEnv("COINGECKO_API_TIER", "pro");
    vi.stubEnv("COINGECKO_API_KEY", "fixture");
    const rpc = vi.fn(async () => Response.json({ result: null }));
    vi.stubGlobal("fetch", rpc);
    expect(await Promise.all([bisonReserveEstimate(), bisonReserveEstimate()])).toEqual([null, null]);
    vi.setSystemTime(at + 4_999);
    expect(await bisonReserveEstimate()).toBeNull();
    expect(rpc).toHaveBeenCalledTimes(1);
    vi.setSystemTime(at + 5_000);
    await bisonReserveEstimate();
    expect(rpc).toHaveBeenCalledTimes(2);
  });
});

describe("CoinGecko closed intervals", () => {
  const market = { address, baseMint: SOL_MINT, quoteMint: USDC_MINT };
  const load = () => gecko.fetchPoolOhlcv90d(address, market);
  function candles(step: number, offsets: number[], through = at / 1000) {
    return Response.json({
      meta: { base: { address: SOL_MINT }, quote: { address: USDC_MINT } },
      data: { attributes: { ohlcv_list: offsets.map(i => [through - step * i, 100, 101, 99, 100, 500]) } },
    });
  }
  it.each([DAY_SEC, FOUR_HOURS_SEC])("applies a 10-minute 1-candle grace at UTC rollover and revalidates after grace expires (%is)", async step => {
    vi.setSystemTime(at - 1);
    const upstream = vi.fn(async (url: string) => step === FOUR_HOURS_SEC && url.includes("/ohlcv/day")
      ? candles(DAY_SEC, []) : candles(step, [4, 3, 2]));
    vi.stubGlobal("fetch", upstream);
    const first = await load();
    expect(first.candles.at(-1)?.timestamp).toBe(at / 1000 - 2 * step);
    const reads = upstream.mock.calls.length;
    expect(await load()).toEqual(first);
    expect(upstream.mock.calls).toHaveLength(reads);
    // Within 10-minute grace window after rollover (1ms): 1-bar lag remains valid
    vi.setSystemTime(at + 1);
    expect((await load()).unavailableReason).toBeUndefined();
    // At 10 minutes (600_000ms): grace expires and stale-history is enforced
    vi.setSystemTime(at + 600_000);
    expect((await load()).unavailableReason).toBe("stale-history");
    expect(upstream.mock.calls.length).toBeGreaterThan(reads);
  });

  it.each([[[5, 4, 3], "stale-history"], [[5, 3, 1], "missing-intervals"]] as const)(
    "rejects older or gapped bars %j even at UTC rollover", async (offsets, reason) => {
      vi.stubGlobal("fetch", async () => candles(DAY_SEC, [...offsets]));
      expect((await load()).unavailableReason).toBe(reason);
    },
  );

  it("keeps the pre-fetch boundary for an in-flight request across UTC midnight and enforces stale-history after grace", async () => {
    vi.setSystemTime(at - 1);
    const through = at / 1000 - DAY_SEC;
    const upstream = vi.fn<(url: string) => Promise<Response>>(async () => {
      vi.setSystemTime(at + 1);
      return candles(DAY_SEC, [3, 2, 1], through);
    });
    vi.stubGlobal("fetch", upstream);
    const result = await load();
    expect(result.unavailableReason).toBeUndefined();
    expect(result.candles.map(c => c.timestamp)).toEqual([through - 3 * DAY_SEC, through - 2 * DAY_SEC, through - DAY_SEC]);
    vi.setSystemTime(at + 600_000);
    expect((await load()).unavailableReason).toBe("stale-history");
    expect(upstream.mock.calls.map(([url]) => new URL(url).searchParams.get("before_timestamp")))
      .toEqual([String(through - 1), String(at / 1000 - 1)]);
  });
});

describe("Kamino account batches", () => {
  const pubkey = (i: number) => new PublicKey(Buffer.alloc(32, i)).toBase58();
  const deposit = { reserve: pubkey(1), liquidityTokenMint: SOL_MINT, maxLtv: "0.65", borrowApy: "0.01" };
  const loans = Array.from({ length: 10 }, (_, i) => ({
    ...deposit, reserve: pubkey(i + 2), liquidityTokenMint: USDC_MINT, borrowApy: "0.0" + i,
  }));

  function account(mint: string, active: boolean) {
    const bytes = Buffer.alloc(Reserve.layout.span);
    const decoded = Reserve.layout.decode(bytes);
    Reserve.layout.encode({ ...decoded, lendingMarket: KAMINO_MAIN_MARKET_ADDRESS,
      liquidity: { ...decoded.liquidity, mintPubkey: mint },
      config: { ...decoded.config, status: active ? 0 : 2, loanToValuePct: 65, liquidationThresholdPct: 72 },
    }, bytes);
    return { owner: PROTOCOL_PROGRAM_IDS.kamino.programId,
      data: [Buffer.concat([Reserve.discriminator, bytes]).toString("base64"), "base64"] };
  }

  it("retries a partial endpoint from scratch, uses the lower slot, and caches the verified pair for 60s", async () => {
    const configured = "https://kamino.invalid";
    const [limited, fallback] = DEFAULT_SOLANA_RPC_FALLBACKS;
    vi.stubEnv("SOLANA_RPC_URL", configured);
    recordRpcFailure(configured, "getMultipleAccounts", 429, "10");
    const rows = [deposit, ...loans];
    const accounts = rows.map((r, i) => account(r.liquidityTokenMint, i === 0 || i === 10));
    const batches: [string, string[]][] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (!init.body) return Response.json(rows);
      const keys: string[] = JSON.parse(String(init.body)).params[0];
      batches.push([url, keys]);
      if (url === limited && keys.length === 1) return new Response(null, { status: 429, headers: { "retry-after": "9" } });
      const slot = url === limited ? 1 : keys.length === 10 ? 300 : 290;
      const value = keys.map(k => accounts[rows.findIndex(r => r.reserve === k)]);
      return Response.json({ result: { context: { slot }, value } });
    });
    const result = await kaminoReference("SOL");
    expect(result).toMatchObject({ debtReserve: loans[9].reserve, borrowApyPct: 9, rpc: { thresholdPct: 72, slot: 290 } });
    const keys = rows.map(r => r.reserve);
    expect(batches).toEqual([limited, fallback].flatMap(url => [[url, keys.slice(0, 10)], [url, keys.slice(10)]]));
    expect(isRpcBackedOff(limited, "getMultipleAccounts")).toBe(true);
    vi.setSystemTime(at + 59_999);
    expect(await kaminoReference("SOL")).toBe(result);
    vi.setSystemTime(at + 60_000);
    expect(await kaminoReference("SOL")).not.toBe(result);
  });

  it("retries a metrics-only pair after 5s when the RPC returns a mismatched length", async () => {
    vi.setSystemTime(at + 120_000);
    const metrics = vi.fn(() => Response.json([deposit, loans[0]]));
    const rpc = vi.fn(() => Response.json({ result: { context: { slot: 9 }, value: [] } }));
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => init.body ? rpc() : metrics());
    const result = await kaminoReference("SOL");
    expect(result.rpc).toBeNull();
    expect(rpc).toHaveBeenCalledTimes(2);
    vi.setSystemTime(at + 124_999);
    expect(await kaminoReference("SOL")).toBe(result);
    vi.setSystemTime(at + 125_000);
    expect(await kaminoReference("SOL")).not.toBe(result);
    expect(metrics).toHaveBeenCalledTimes(2);
  });
});

describe("execution schemas and USDC units", () => {
  const step = {
    id: "buy", stepNumber: 1, protocol: "jupiter", actionKind: "buy", titleVi: "Mua", titleEn: "Buy",
    subtitleVi: "", subtitleEn: "", inputMint: USDC_MINT, inputSymbol: "USDC", outputMint: SOL_MINT,
    outputSymbol: "SOL", amountUsd: 1000, deepLinkUrl: "https://jup.ag/", deepLinkLabel: "Jupiter",
    amountFormula: "a".repeat(400), tokenAmountFormula: "b".repeat(400), collateralAmountFormula: "c".repeat(400),
    loopIterations: 15, poolAddress: "p".repeat(80),
  };
  const config = { specId: "s".repeat(80), titleVi: "Lệnh", titleEn: "Flow", baseSymbol: "SOL", baseMint: SOL_MINT,
    poolAddress: step.poolAddress, steps: [step] };
  const post = (executionFlowConfig: typeof config) => plan(new NextRequest("http://localhost/api/whiteboard-plan", {
    method: "POST", body: JSON.stringify({ prompt: "Inspect this plan", currentGraph: {
      nodes: [{ id: "flow", kind: "execution-flow", title: "Flow", executionFlowConfig }], edges: [],
    } }),
  }));

  it("keeps specId and long execution fields through the actual whiteboard request parser", async () => {
    const run = vi.spyOn(agent, "runAgentGenUi").mockImplementation(async ({ currentGraph }) => ({
      nextGraph: currentGraph, reply: "OK", toolTrace: [], followUpPrompts: [], newlyAddedNodeIds: [], plannerSource: "local",
    }));
    const res = await post(config);
    expect(res.status).toBe(200);
    expect((await res.json()).nextGraph.nodes[0].executionFlowConfig).toEqual(config);
    expect((await post({ ...config, steps: [{ ...step, amountFormula: "a".repeat(500), loopIterations: 20 }] })).status).toBe(200);
    expect((await post({ ...config, specId: "s".repeat(81) })).status).toBe(400);
    for (const change of [{ poolAddress: "p".repeat(81) }, { loopIterations: 21 }, { amountFormula: "a".repeat(501) },
      { tokenAmountFormula: "b".repeat(501) }, { collateralAmountFormula: "c".repeat(501) }]) {
      expect((await post({ ...config, steps: [{ ...step, ...change }] })).status).toBe(400);
    }
    expect(run).toHaveBeenCalledTimes(2);
  });

  it.each(["USDG", "FDUSD", "EURC", "USDY"])("uses the canonical peg classification for %s in protocol simulation", async symbol => {
    vi.spyOn(onchain, "fetchSolanaMintOnChainIntel").mockRejectedValue(new Error("offline"));
    const fetcher = vi.fn<(url: string) => Promise<Response>>(async () => Response.json({ error: "No route" }, { status: 400 }));
    vi.stubGlobal("fetch", fetcher);
    const inputMint = KNOWN_SYMBOL_MINTS[symbol];
    const res = await simulate(new NextRequest("http://localhost/api/protocol-simulate", {
      method: "POST", body: JSON.stringify({ protocol: "jupiter", amountUsd: 10, inputMint, outputMint: SOL_MINT }),
    }));
    expect((await res.json()).ok).toBe(false);
    const url = new URL(fetcher.mock.calls[0][0]);
    expect(url.pathname).toBe("/swap/v1/quote");
    const pegged = symbol === "USDG" || symbol === "FDUSD";
    expect(url.searchParams.get("inputMint")).toBe(pegged ? inputMint : USDC_MINT);
    expect(url.searchParams.get("outputMint")).toBe(pegged ? SOL_MINT : inputMint);
    expect(url.searchParams.get("amount")).toBe("10000000");
  });

  it.each([[1000 / 3, 333.333333, "333333333"], [1.0000005, 1.000001, "1000001"], [0.0000005, 0.000001, "1"]] as const)(
    "rounds %s USDC half-up once and matches the same exact input in every entry point", async (amountUsd, normalized, atoms) => {
      const fetcher = vi.fn(async (url: string) => Response.json({
        inputMint: USDC_MINT, outputMint: SOL_MINT, inAmount: new URL(url).searchParams.get("amount"),
        outAmount: "10000", otherAmountThreshold: "9950", slippageBps: 50, contextSlot: 50, priceImpactPct: "0.001",
        routePlan: [{ percent: 100, swapInfo: { label: "Orca", inputMint: USDC_MINT, outputMint: SOL_MINT, ammKey: address } }],
      }));
      vi.stubGlobal("fetch", fetcher);
      const params = { amountUsd, outputMint: SOL_MINT, feeBps: 25, poolReserveUsd: 1_000_000 };
      const result = await onchain.fetchJupiterLiveQuote(params);
      expect(result.quote.inAmount).toBe(atoms);
      expect(result.comparisonCurve.filter(p => p.isSelectedSize)).toMatchObject([{ orderSizeUsd: normalized }]);
      expect(plannerBuyQuote(result, SOL_MINT, amountUsd)?.inAmount).toBe(atoms);
      expect(plannerBuyQuote(result, SOL_MINT, normalized + 0.000001)).toBeNull();
      const runner = new AgentToolRunner();
      expect(await runner.checkJupiterExecution(params)).toMatchObject({ source: "jupiter-live", amountUsd: normalized });
      expect(runner.evidence.jupiter?.quote.inAmount).toBe(atoms);
    },
  );

  it("refuses invalid, sub-atom and unsafe quantities before making a request", async () => {
    const runner = new AgentToolRunner();
    const valid = solAuditFixture(pool, 1000, at).evidence.jupiter;
    for (const amountUsd of [NaN, Infinity, 0, -1, 0.0000004, Number.MAX_SAFE_INTEGER]) {
      const params = { amountUsd, outputMint: SOL_MINT, poolReserveUsd: 1_000_000 };
      await expect(onchain.fetchJupiterLiveQuote(params)).rejects.toThrow(RangeError);
      expect(await runner.checkJupiterExecution(params)).toEqual({ available: false });
      expect(plannerBuyQuote(valid, SOL_MINT, amountUsd)).toBeNull();
    }
    expect(fetch).not.toHaveBeenCalled();
  });
});
