import { afterEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { stakePoolOutput } from "../protocol-tx/stake-pool-amount";
import { buildJitoProtocolTx } from "../protocol-tx/jito";
import { JITOSOL_MINT } from "../protocol-simulate";
import { SOL_MINT } from "../solana-onchain";
import { PUBLIC_DRY_RUN_SIGNER } from "../jupiter-simulate";

const pool = {
  totalLamports: "12000000000000000", poolTokenSupply: "10000000000000000",
  solDepositFee: { numerator: 1, denominator: 100 },
  solWithdrawalFee: { numerator: 1, denominator: 100 }, solReferralFee: 25,
};

afterEach(() => { vi.unstubAllGlobals(); });

describe("Demo native Jito sizing", () => {
  it("floors minting, rounds fees up and credits the user's referral account", () => {
    // 1202 lamports -> 1001 minted, fee 11, referral 2.
    expect(stakePoolOutput(pool, 1202, "stake")).toBe(992);
    // 1001 units -> burn 990 after fees, return 1188 lamports.
    expect(stakePoolOutput(pool, 1001, "unstake")).toBe(1188);
  });
  it("never creates SOL through a stake/unstake round trip", () => {
    fc.assert(fc.property(fc.integer({ min: 5_000_000, max: 1e12 }), (n) => {
      const minted = stakePoolOutput(pool, n, "stake");
      expect(stakePoolOutput(pool, minted, "unstake")).toBeLessThanOrEqual(n);
    }));
  });
  it("rejects absent rates and zero output", () => {
    expect(() => stakePoolOutput({ ...pool, totalLamports: "0" }, 1e9, "stake")).toThrow();
    expect(() => stakePoolOutput({ ...pool, poolTokenSupply: "0" }, 1e9, "unstake")).toThrow();
    expect(() => stakePoolOutput(pool, 1, "unstake")).toThrow();
  });
  it.each([0.004999999, 1.0000000001, 0, -2])("does not increase or replace %s SOL", async (inputAmountUi) => {
    const fetcher = vi.fn(() => { throw new Error("No network"); });
    vi.stubGlobal("fetch", fetcher);
    const response = await buildJitoProtocolTx({
      protocol: "jito", actionKind: "stake", inputMint: SOL_MINT, outputMint: JITOSOL_MINT,
      inputAmountUi, amountUsd: 100, userPublicKey: PUBLIC_DRY_RUN_SIGNER, dryRunMode: true,
      slippageBps: 50, priorityFeeTier: "auto", jitoMev: false, riskOverrideConfirmed: false,
    });
    expect(response).toMatchObject({ ok: false, code: "INVALID_AMOUNT", transactions: [] });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
