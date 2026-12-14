import { describe, expect, it } from "vitest";
import { checkClmm, decodeOrcaFee } from "../market-risk/orca-fees";
import { feePercent, grossFeeApr, lpFeeReference, marketFee, modelFeeApr } from "../market-risk/pool-fees";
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
    const { PublicKey } = await import("@solana/web3.js");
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
