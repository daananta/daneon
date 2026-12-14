import { PublicKey } from "@solana/web3.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SOLANA_RPC_FALLBACKS } from "../jupiter-simulate";
import { checkClmm, clmmAccounts, decodeOrcaFee } from "../market-risk/orca-fees";
import { clmmVenue, feePercent, grossFeeApr, lpFeeReference, marketFee, matchesLpVenue, modelFeeApr } from "../market-risk/pool-fees";
import { isRpcBackedOff, recordRpcFailure } from "../rpc-backoff";
import { SOL_MINT, USDC_MINT } from "../solana-onchain";
import recorded from "./fixtures/orca-whirlpool.json";

const pair = { address: recorded.address, baseMint: SOL_MINT, quoteMint: USDC_MINT, dexId: "orca" };
describe("pool fee provenance", () => {
  it("distinguishes an unknown tier, a stated zero and sub-bp tiers", () => {
    for (const v of [undefined, null, "", false, NaN, -0.1, "10%", Infinity]) {
      expect(marketFee("SOL / USDC", v, 1).feeTierBps).toBeNull();
    }
    expect(marketFee("SOL / USDC 0.04%", "0", 1).feeTierBps).toBe(0);
    expect(marketFee("SOL / USDC 0.005%", null, 1)).toMatchObject({ feeTierBps: 0.5,
      feeObservation: { source: "pool-label" } });
    expect(feePercent(0.5)).toBe("0.005%");
    expect(feePercent(null)).toBe("—");
    expect(grossFeeApr(10, 0, 1)).toBeNull();
    expect(grossFeeApr(10, 100, null)).toBeNull();
    expect(modelFeeApr(10, 100, 0)).toBe(0);
    expect(modelFeeApr(10, 100, null)).toBeNull();
  });
  it("validates CLMM owner, exact pair and Raydium pool PDA before exposing a deposit route", async () => {
    const { CLMM_PROGRAM_ID, getPdaPoolId, PoolInfoLayout } = await import("@raydium-io/raydium-sdk-v2");
    const config = new PublicKey(recorded.address), a = new PublicKey(SOL_MINT), b = new PublicKey(USDC_MINT);
    const { publicKey, nonce } = getPdaPoolId(CLMM_PROGRAM_ID, config, a, b);
    const bytes = Buffer.alloc(PoolInfoLayout.span);
    bytes[PoolInfoLayout.offsetOf("bump")] = nonce;
    for (const [key, val] of [["configId", config], ["mintA", a], ["mintB", b]] as const) {
      val.toBuffer().copy(bytes, PoolInfoLayout.offsetOf(key));
    }
    bytes.writeUInt16LE(1, PoolInfoLayout.offsetOf("tickSpacing"));
    bytes[PoolInfoLayout.offsetOf("sqrtPriceX64") + 8] = 1;
    const raw = { data: [bytes.toString("base64"), "base64"], owner: CLMM_PROGRAM_ID.toBase58() };
    const pool = { ...pair, dexId: "raydium-clmm", address: publicKey.toBase58() };
    expect((await checkClmm(pool, raw, 42, 123))?.clmmObservation).toMatchObject({ slot: 42, venue: "raydium" });
    expect(await checkClmm({ ...pool, dexId: "raydium-cpmm" }, raw, 42, 123)).toBeNull();
    expect(await checkClmm({ ...pool, address: recorded.address }, raw, 42, 123)).toBeNull();
    expect(await checkClmm({ ...pool, quoteMint: recorded.address }, raw, 42, 123)).toBeNull();
    expect(await checkClmm(pool, { ...raw, owner: recorded.owner }, 42, 123)).toBeNull();
    expect((await checkClmm(pair, recorded, recorded.slot, 123))?.clmmObservation.venue).toBe("orca");
  });

  it("decodes a recorded Whirlpool and rejects wrong owners and token pairs", () => {
    const fee = decodeOrcaFee(pair, recorded, recorded.slot, 123);
    expect(fee).toEqual({ feeTierBps: 4, feeObservation: { source: "orca-rpc", slot: 480831969,
      observedAt: 123, adaptive: false, baseBps: 4 } });
    expect(decodeOrcaFee({ ...pair, baseMint: USDC_MINT, quoteMint: SOL_MINT }, recorded, 1, 123)?.feeTierBps).toBe(4);
    expect(decodeOrcaFee(pair, { ...recorded, owner: SOL_MINT }, 1, 123)).toBeNull();
    expect(decodeOrcaFee({ ...pair, quoteMint: SOL_MINT }, recorded, 1, 123)).toBeNull();
    expect(grossFeeApr(32211177.8370119, 14174164.7353, fee!.feeTierBps)).toBeCloseTo(33.18, 2);
  });
  it("shows a fee reference only for the LP step's own venue, account, and two mints", () => {
    const step = { protocol: "orca" as const, poolAddress: pair.address, inputMint: SOL_MINT, secondaryInputMint: USDC_MINT };
    const pool = { ...pair, ...decodeOrcaFee(pair, recorded, recorded.slot, 1), volume24hUsd: 50, reserveUsd: 100,
      observation: { source: "coingecko-pro", observedAt: 10 } };
    const anchor = { ...pool, address: "other", dexId: "raydium-clmm", feeTierBps: 25 };
    expect(lpFeeReference(step, [anchor, pool])?.feeTierBps).toBe(4);
    expect(lpFeeReference(step, [null, {}, anchor, { ...pool, feeTierBps: 25 }])).toBeNull();
    expect(lpFeeReference({ ...step, secondaryInputMint: SOL_MINT }, [pool])).toBeNull();
    expect(lpFeeReference({ ...step, protocol: "raydium" }, [pool])).toBeNull();
    expect(lpFeeReference({ ...step, poolAddress: undefined }, [pool])).toBeNull();
  });
  it("does not use the base rate as the current rate on an adaptive pool", () => {
    const data = Buffer.from(recorded.data[0], "base64");
    // Fee tier index seed follows the tick spacing in the Whirlpool account.
    data[43] ^= 1;
    const adaptive = decodeOrcaFee(pair, { ...recorded, data: [data.toString("base64"), "base64"] }, 1, 123);
    expect(adaptive).toMatchObject({ feeTierBps: null, feeObservation: { adaptive: true, baseBps: 4 } });
  });
});

const dlmm = { ...pair, dexId: "meteora_dlmm" };
function lbPair(change?: (data: Buffer) => void, size = 904) {
  const data = Buffer.alloc(size);
  data.set([33, 11, 49, 98, 181, 101, 177, 13]);
  data.writeUInt16LE(25, 80);
  new PublicKey(SOL_MINT).toBuffer().copy(data, 88);
  new PublicKey(USDC_MINT).toBuffer().copy(data, 120);
  change?.(data);
  return { owner: "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo", data: [data.toString("base64"), "base64"] };
}

describe("DLMM account identity and RPC batches", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("recognizes venue suffixes and checks both DLMM mint orders without inferring a fee", async () => {
    expect(matchesLpVenue("Orca_whirlpool", "orca")).toBe(true);
    expect(matchesLpVenue("meteora_dlmm", "meteora")).toBe(true);
    expect(matchesLpVenue("meteoradex", "meteora")).toBe(false);
    expect(clmmVenue("meteora-damm-v2")).toBeUndefined();
    for (const dexId of ["meteora", "Meteora-DLMM", "meteora_dlmm"]) {
      expect(await checkClmm({ ...dlmm, dexId }, lbPair(), 44, 123)).toEqual({
        clmmObservation: { source: "solana-rpc", venue: "meteora", slot: 44, observedAt: 123,
          address: dlmm.address, baseMint: SOL_MINT, quoteMint: USDC_MINT },
      });
    }
    const reversed = { ...dlmm, baseMint: USDC_MINT, quoteMint: SOL_MINT };
    expect((await checkClmm(reversed, lbPair(), 44, 123))?.clmmObservation).toMatchObject({
      baseMint: USDC_MINT, quoteMint: SOL_MINT,
    });
  });

  it("rejects wrong DLMM owners, discriminators, sizes, zero bin steps and incorrect mint pairs", async () => {
    for (const raw of [
      { ...lbPair(), owner: recorded.owner }, lbPair(data => { data[7] ^= 1; }),
      lbPair(undefined, 903), lbPair(undefined, 905), lbPair(data => data.writeUInt16LE(0, 80)),
      lbPair(data => { data[88] ^= 1; }), lbPair(data => { data[151] ^= 1; }),
      lbPair(data => data.copy(data, 120, 88, 120)),
    ]) expect(await checkClmm(dlmm, raw, 44, 123)).toBeNull();
    expect(await checkClmm({ ...dlmm, dexId: "meteora-damm-v2" }, lbPair(), 44, 123)).toBeNull();
  });

  it("skips backed-off endpoints before limiting retries and preserves the account order across chunks", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const configured = "https://rpc.invalid";
    const [limited, fallback] = DEFAULT_SOLANA_RPC_FALLBACKS;
    vi.stubEnv("SOLANA_RPC_URL", configured);
    recordRpcFailure(configured, "getMultipleAccounts", 429, "30");
    const pools = Array.from({ length: 13 }, (_, i) => ({ ...dlmm, address: new PublicKey(Buffer.alloc(32, i + 1)).toBase58() }));
    const addresses = pools.map(p => p.address);
    const fetcher = vi.fn(async (url: string, init: RequestInit) => {
      if (url === limited) return new Response(null, { status: 429, headers: { "Retry-After": "7" } });
      const keys: string[] = JSON.parse(String(init.body)).params[0];
      const value = keys.map(k => k === addresses[11] ? null : lbPair());
      return Response.json({ result: { context: { slot: keys.length }, value } });
    });
    vi.stubGlobal("fetch", fetcher);
    const checks = await clmmAccounts(pools);
    expect(fetcher.mock.calls.some(([url]) => url === configured)).toBe(false);
    const batches = fetcher.mock.calls.filter(([url]) => url === fallback)
      .map(([, init]) => JSON.parse(String(init.body)).params[0]);
    expect(batches).toEqual([addresses.slice(0, 10), addresses.slice(10)]);
    expect(checks(pools[9])?.clmmObservation.slot).toBe(10);
    expect(checks(pools[10])?.clmmObservation.slot).toBe(3);
    expect(checks(pools[11])).toBeNull();
    expect(checks(pools[12])?.clmmObservation.address).toBe(addresses[12]);
    expect(isRpcBackedOff(limited, "getMultipleAccounts")).toBe(true);
    fetcher.mockClear();
    fetcher.mockResolvedValueOnce(Response.json({ result: { context: { slot: 55 }, value: [lbPair()] } }));
    const retried = await clmmAccounts(pools);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetcher.mock.calls[0][1].body)).params[0]).toEqual([addresses[11]]);
    expect(retried(pools[11])?.clmmObservation.slot).toBe(55);
    vi.setSystemTime(Date.now() + 7_000);
    expect(isRpcBackedOff(limited, "getMultipleAccounts")).toBe(false);
  });

  it("does not evict a newer verified result when an older pending read resolves null", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const pool = { ...dlmm, address: new PublicKey(Buffer.alloc(32, 71)).toBase58() };
    let finish!: (res: Response) => void;
    const pending = new Promise<Response>(resolve => { finish = resolve; });
    const fetcher = vi.fn(async () => Response.json({ result: { context: { slot: 99 }, value: [lbPair()] } }))
      .mockReturnValueOnce(pending);
    vi.stubGlobal("fetch", fetcher);
    const older = clmmAccounts([pool]);
    vi.setSystemTime(Date.now() + 60_000);
    const current = await clmmAccounts([pool]);
    expect(current(pool)?.clmmObservation.slot).toBe(99);
    finish(Response.json({ result: { context: { slot: 98 }, value: [null] } }));
    expect((await older)(pool)).toBeNull();
    expect((await clmmAccounts([pool]))(pool)).toEqual(current(pool));
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
