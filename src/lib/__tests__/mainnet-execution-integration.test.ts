import { SOL_POOL, PAXG_POOL } from "./helpers/pbt-strategy-ir-arbs";
import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { getAssociatedTokenAddressSync, createCloseAccountInstruction } from "@solana/spl-token";
import { decodeSwapTransaction, verifySwapTransaction } from "@/lib/verify-swap-transaction";
import * as policy from "@/lib/execution-policy";
import { POST as jupiterSwapPOST } from "@/app/api/jupiter-swap/route";
import { POST as protocolTxPOST } from "@/app/api/protocol-tx/route";
import { GET as solanaConfirmGET } from "@/app/api/solana-confirm/route";
import { POST as solanaSendPOST } from "@/app/api/solana-send/route";
import { POST as whiteboardPlanPOST } from "@/app/api/whiteboard-plan/route";
import { parseAndNormalizeGenUiAppSpec } from "@/lib/genui-engine";
import {
  createEmptySpecHistory,
  GENUI_SPEC_HISTORY_LIMIT,
  pushSpecHistorySnapshot,
  redoSpecHistory,
  tryApplyLocalGenUiPatch,
  undoSpecHistory,
} from "@/lib/genui/element-patch";
import { localizeGenUiSpec } from "@/lib/genui/localize-spec";
import type { GatheredEvidence } from "@/lib/genui/types";
import { compileStrategyIR, validateStrategyIR } from "@/lib/strategy-ir";
import { computeClmmBaseWeight } from "@/lib/harness/quant-calculator";
import {
  clearHarnessSessionsForTest,
  getOrCreateHarnessSession,
  hashClientKey,
  recordSessionCalculation,
  runWithSessionClientScope,
} from "@/lib/harness/session-store";
import { JITOSOL_MINT, PROTOCOL_PROGRAM_IDS } from "@/lib/protocol-simulate";
import {
  buildJitoProtocolTx,
  buildJupiterProtocolTx,
  checkQuoteDriftExceeded,
  computeClmmDepositTokenASpotUsd,
  computeClmmTokenADepositWeight,
  computeMeteoraDlmmBinRange,
  MSOL_MINT,
  normalizeClmmSlippageBps,
  ProtocolTxRequestSchema,
  resolveDesiredClmmTokenAUi,
  resolveMintDecimalsOnChain,
  simulateMultiTxBundle,
  simulateVersionedTxBase64,
  verifyKaminoSplitTransactions,
} from "@/lib/protocol-tx";
import {
  getClientIp,
  resetProxyTrustWarningForTest,
  resetRateLimitStore,
} from "@/lib/rate-limit";
import { SOL_MINT, USDC_MINT } from "@/lib/solana-onchain";

const VALID_USER_PUBKEY = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const RANDOM_TOKEN_MINT = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";

// Synthetic v1 layout for offline instruction checks only. No RPC or signing.
function swapFixture(extra?: TransactionInstruction): VersionedTransaction {
  const payer = new PublicKey(VALID_USER_PUBKEY);
  const src = getAssociatedTokenAddressSync(new PublicKey(USDC_MINT), payer, true);
  const dst = getAssociatedTokenAddressSync(new PublicKey(SOL_MINT), payer, true);
  const programId = new PublicKey(PROTOCOL_PROGRAM_IDS.jupiter.programId);
  const data = Buffer.alloc(36);
  data.set(Buffer.from("e517cb977ae3ad2a", "hex"));
  data.writeUInt32LE(1, 8);
  data.writeBigUInt64LE(BigInt("100000000"), 17);
  data.writeBigUInt64LE(BigInt("1600000000"), 25);
  data.writeUInt16LE(50, 33);
  const route = new TransactionInstruction({
    programId, data,
    keys: [new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"), payer, src,
      dst, programId, new PublicKey(SOL_MINT), programId,
      new PublicKey("D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf"), programId]
      .map((pubkey, i) => ({ pubkey, isSigner: i === 1, isWritable: i === 2 || i === 3 })),
  });
  return new VersionedTransaction(new TransactionMessage({
    payerKey: payer, recentBlockhash: "11111111111111111111111111111111",
    instructions: [route, createCloseAccountInstruction(dst, payer, payer), ...(extra ? [extra] : [])],
  }).compileToV0Message());
}

function makeValidEmptyV0TxBase64(): string {
  const payer = new PublicKey(VALID_USER_PUBKEY);
  const msg = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: "11111111111111111111111111111111",
    instructions: [
      SystemProgram.transfer({
        fromPubkey: payer,
        toPubkey: Keypair.generate().publicKey,
        lamports: 1_000,
      }),
    ],
  }).compileToV0Message();
  const tx = new VersionedTransaction(msg);
  return Buffer.from(tx.serialize()).toString("base64");
}

describe("Phase 3 Integration: /api/jupiter-swap fail-closed, impersonation & zero-TOCTOU", () => {
  it("fails closed (503 SAFETY_GATE_UNAVAILABLE) when on-chain RPC verification fails for non-USDC/SOL tokens", async () => {
    resetRateLimitStore();
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/swap/v1/quote")) {
          return new Response(
            JSON.stringify({
              inputMint: USDC_MINT, outputMint: RANDOM_TOKEN_MINT, inAmount: "100000000",
              otherAmountThreshold: "497500000", slippageBps: 50,
              outAmount: "500000000",
              priceImpactPct: "0.001",
              routePlan: [{ swapInfo: { label: "Orca" } }],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        // Fail all Solana RPC & GeckoTerminal endpoints
        return new Response("RPC unavailable", { status: 503 });
      });

    try {
      const req = new NextRequest("http://localhost:3000/api/jupiter-swap", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          inputMint: USDC_MINT,
          outputMint: RANDOM_TOKEN_MINT,
          amountRaw: "100000000",
          slippageBps: 50,
          userPublicKey: VALID_USER_PUBKEY,
          outputSymbol: "JUP",
          expectedOutAmountRaw: "500000000", minimumOutAmountRaw: "497500000",
          riskOverrideConfirmed: false,
        }),
      });
      const res = await jupiterSwapPOST(req);
      const json = await res.json();
      expect(res.status).toBe(503);
      expect(json.code).toBe("SAFETY_GATE_UNAVAILABLE");
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("blocks canonical token impersonation (403 DANGER_RISK_CONFIRM_REQUIRED) before building a TX", async () => {
    resetRateLimitStore();
    const fakeSolMint = Keypair.generate().publicKey.toBase58();
    const req = new NextRequest("http://localhost:3000/api/jupiter-swap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        inputMint: USDC_MINT,
        outputMint: fakeSolMint,
        amountRaw: "100000000",
        slippageBps: 50,
        userPublicKey: VALID_USER_PUBKEY,
        outputSymbol: "SOL", // Impersonating canonical SOL on a non-SOL mint!
        riskOverrideConfirmed: false,
      }),
    });
    const res = await jupiterSwapPOST(req);
    const json = await res.json();
    expect(res.status).toBe(403);
    expect(json.code).toBe("DANGER_RISK_CONFIRM_REQUIRED");
  });

  it("blocks TOCTOU quote drift (409 QUOTE_DRIFT_EXCEEDED) when live outAmount drops below slippageBps", async () => {
    resetRateLimitStore();
    const drift = checkQuoteDriftExceeded({
      expectedOutAmountRaw: "1000000000",
      liveOutAmountRaw: "980000000", // -2.0% drift
      slippageBps: 50, // 0.5% tolerance
    });
    expect(drift.drifted).toBe(true);
    expect(drift.dropBps).toBe(200);

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/swap/v1/quote")) {
          return new Response(
            JSON.stringify({
              outAmount: "950000000", // -5% drop vs expected 1_000_000_000!
              priceImpactPct: "0.002",
              routePlan: [{ swapInfo: { label: "Orca" } }],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response("unexpected", { status: 500 });
      });

    try {
      const req = new NextRequest("http://localhost:3000/api/jupiter-swap", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          inputMint: USDC_MINT,
          outputMint: SOL_MINT,
          amountRaw: "100000000",
          slippageBps: 50,
          userPublicKey: VALID_USER_PUBKEY,
          outputSymbol: "SOL",
          expectedOutAmountRaw: "1000000000", minimumOutAmountRaw: "995000000",
        }),
      });
      const res = await jupiterSwapPOST(req);
      const json = await res.json();
      expect(res.status).toBe(409);
      expect(json.code).toBe("QUOTE_DRIFT_EXCEEDED");
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("rejects recipient, amount, slippage and additional transfer mismatches", () => {
    const order = {
      wallet: VALID_USER_PUBKEY, inputMint: USDC_MINT, outputMint: SOL_MINT,
      amountRaw: "100000000", quotedOut: "1600000000", minimumOut: "1592000000",
      slippageBps: 50, priorityFeeTier: "auto" as const,
    };
    const tx = swapFixture();
    expect(verifySwapTransaction(tx, order)).toBe(true);
    for (const change of [{ inputMint: RANDOM_TOKEN_MINT }, { amountRaw: "100000001" },
      { minimumOut: "1592000001" }, { slippageBps: 49 }, { quotedOut: "1600000001" }]) {
      expect(verifySwapTransaction(tx, { ...order, ...change })).toBe(false);
    }
    const extra = SystemProgram.transfer({
      fromPubkey: new PublicKey(VALID_USER_PUBKEY), toPubkey: new PublicKey(RANDOM_TOKEN_MINT), lamports: 1,
    });
    expect(verifySwapTransaction(swapFixture(extra), order)).toBe(false);
    expect(() => decodeSwapTransaction(Uint8Array.from([...tx.serialize(), 0]))).toThrow();
    expect(verifySwapTransaction(decodeSwapTransaction(tx.serialize()), order)).toBe(true);
    const signed = swapFixture();
    signed.signatures[0][0] = 1;
    expect(verifySwapTransaction(signed, order)).toBe(false);
    for (const index of [0, 5, 6, 7, 8]) {
      const badAccount = swapFixture();
      badAccount.message.compiledInstructions[0].accountKeyIndexes[index] = 0;
      expect(verifySwapTransaction(badAccount, order)).toBe(false);
    }
    const emptyRoute = swapFixture();
    emptyRoute.message.compiledInstructions[0].data[8] = 0;
    expect(verifySwapTransaction(emptyRoute, order)).toBe(false);
    const accounts = tx.message.compiledInstructions[0].accountKeyIndexes;
    accounts[3] = accounts[2];
    expect(verifySwapTransaction(tx, order)).toBe(false);
  });

  it("simulates the verified payload, blocking revert (422) and accepting a successful simulated JUP6 invocation", async () => {
    resetRateLimitStore();
    const validTxB64 = Buffer.from(swapFixture().serialize()).toString("base64");
    let simulateShouldFail = true;
    let height = 480_199_985;
    let existingWrapped = false;
    let genesis = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
    let expiry: number | undefined = 480_200_000;
    let simulated: unknown[] = [];

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/swap/v1/quote")) {
          return new Response(
            JSON.stringify({
              inputMint: USDC_MINT, outputMint: SOL_MINT, inAmount: "100000000",
              otherAmountThreshold: "1592000000", slippageBps: 50,
              outAmount: "1600000000",
              priceImpactPct: "0.0008",
              routePlan: [{ swapInfo: { label: "Orca Whirlpool" } }],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (url.includes("/swap/v1/swap")) {
          return new Response(
            JSON.stringify({
              swapTransaction: validTxB64,
              lastValidBlockHeight: expiry,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        const bodyText = typeof init?.body === "string" ? init.body : "";
        const rpc = (result: unknown) => Response.json({ jsonrpc: "2.0", id: 1, result });
        if (bodyText.includes("getGenesisHash")) return rpc(genesis);
        if (bodyText.includes("getBlockHeight")) return rpc(height);
        if (bodyText.includes("getAccountInfo")) return rpc({
          context: { slot: 480_123_456 }, value: existingWrapped ? { lamports: 1 } : null,
        });
        if (bodyText.includes("simulateTransaction")) {
          simulated = JSON.parse(bodyText).params;
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              result: {
                context: { slot: 480_123_456 },
                value: simulateShouldFail
                  ? {
                      err: { InstructionError: [2, { Custom: 6001 }] },
                      unitsConsumed: 84_000,
                      logs: [
                        `Program ${PROTOCOL_PROGRAM_IDS.jupiter.programId} invoke [1]`,
                        "Program log: SlippageToleranceExceeded",
                        `Program ${PROTOCOL_PROGRAM_IDS.jupiter.programId} failed: custom program error: 0x1771`,
                      ],
                    }
                  : {
                      err: null,
                      unitsConsumed: 112_450,
                      logs: [
                        `Program ${PROTOCOL_PROGRAM_IDS.jupiter.programId} invoke [1]`,
                        `Program ${PROTOCOL_PROGRAM_IDS.jupiter.programId} success`,
                      ],
                    },
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response("unexpected", { status: 500 });
      });

    try {
      // 1) Exact-TX simulation fails -> MUST block signing with 422
      const failReq = new NextRequest("http://localhost:3000/api/jupiter-swap", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          inputMint: USDC_MINT,
          outputMint: SOL_MINT,
          amountRaw: "100000000",
          slippageBps: 50,
          userPublicKey: VALID_USER_PUBKEY,
          outputSymbol: "SOL",
          expectedOutAmountRaw: "1600000000", minimumOutAmountRaw: "1592000000",
        }),
      });
      const failRes = await jupiterSwapPOST(failReq);
      const failJson = await failRes.json();
      expect(failRes.status).toBe(422);
      expect(failJson.code).toBe("SIMULATION_FAILED");

      // 2) Exact-TX simulation passes invoking JUP6Lkb... -> returns 200 + deserializable VersionedTransaction
      simulateShouldFail = false;
      const okReq = new NextRequest("http://localhost:3000/api/jupiter-swap", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          inputMint: USDC_MINT,
          outputMint: SOL_MINT,
          amountRaw: "100000000",
          slippageBps: 50,
          userPublicKey: VALID_USER_PUBKEY,
          outputSymbol: "SOL",
          expectedOutAmountRaw: "1600000000", minimumOutAmountRaw: "1592000000",
        }),
      });
      const attempt = () => jupiterSwapPOST(new NextRequest(okReq.clone()));
      const okRes = await attempt();
      const okJson = await okRes.json();
      expect(okRes.status).toBe(200);
      expect(okJson.swapTransaction).toBe(validTxB64);
      expect(okJson.simulation.ok).toBe(true);
      expect(okJson.simulation.targetProgramInvoked).toBe(true);
      expect(okJson.simulation.programIdsInvoked).toContain(
        PROTOCOL_PROGRAM_IDS.jupiter.programId
      );
      const deserialized = VersionedTransaction.deserialize(
        Buffer.from(okJson.swapTransaction, "base64")
      );
      expect(deserialized.version).toBe(0);
      expect(simulated).toEqual([okJson.swapTransaction, expect.objectContaining({
        sigVerify: false, replaceRecentBlockhash: false,
      })]);
      expect(okJson.simulation.currentBlockHeight).toBe(height);
      const blocked = async (status: number) => {
        const r = await attempt();
        expect(r.status).toBe(status);
        expect(await r.json()).not.toHaveProperty("swapTransaction");
      };
      height++;
      await blocked(422);
      height--;
      existingWrapped = true;
      await blocked(422);
      existingWrapped = false;
      genesis = "devnet";
      await blocked(422);
      expiry = undefined;
      await blocked(502);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

describe("Phase 3 Integration: /api/protocol-tx & real CPI verification invariant", () => {
  it("rejects invalid parameters with HTTP 400 and enforces strict targetProgramInvoked for all 6 protocols", async () => {
    resetRateLimitStore();
    const badReq = new NextRequest("http://localhost:3000/api/protocol-tx", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        protocol: "kamino",
        userPublicKey: "not-a-valid-pubkey",
      }),
    });
    const badRes = await protocolTxPOST(badReq);
    expect(badRes.status).toBe(400);

    // Verify simulateVersionedTxBase64 NEVER passes if target program ID is absent from BPF VM logs
    const validTxB64 = makeValidEmptyV0TxBase64();
    for (const proto of ["jupiter", "jito", "kamino", "orca", "raydium", "meteora"] as const) {
      const targetId = PROTOCOL_PROGRAM_IDS[proto].programId;

      const missingTargetSpy = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              result: {
                context: { slot: 480_200_001 },
                value: {
                  err: null,
                  unitsConsumed: 5_000,
                  logs: [
                    "Program 11111111111111111111111111111111 invoke [1]",
                    "Program 11111111111111111111111111111111 success",
                  ],
                },
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          )
        );
      const missRes = await simulateVersionedTxBase64({
        txBase64: validTxB64,
        targetProgramId: targetId,
        dryRunMode: true,
      });
      missingTargetSpy.mockRestore();
      expect(missRes.ok, `${proto} must fail if target CPI missing`).toBe(false);
      expect(missRes.targetProgramInvoked).toBe(false);

      const presentTargetSpy = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              result: {
                context: { slot: 480_200_002 },
                value: {
                  err: null,
                  unitsConsumed: 92_000,
                  logs: [
                    `Program ${targetId} invoke [1]`,
                    `Program ${targetId} success`,
                  ],
                },
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          )
        );
      const hitRes = await simulateVersionedTxBase64({
        txBase64: validTxB64,
        targetProgramId: targetId,
        dryRunMode: true,
      });
      presentTargetSpy.mockRestore();
      expect(hitRes.ok, `${proto} must pass when target CPI invoked`).toBe(true);
      expect(hitRes.targetProgramInvoked).toBe(true);
      expect(hitRes.programIdsInvoked).toContain(targetId);
      expect(hitRes.programsInvoked).toContain(PROTOCOL_PROGRAM_IDS[proto].label);
    }
  });

  it("builds & returns a deserializable VersionedTransaction via POST /api/protocol-tx for Jupiter", async () => {
    resetRateLimitStore();
    const validTxB64 = makeValidEmptyV0TxBase64();
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/swap/v1/quote")) {
          return new Response(
            JSON.stringify({
              inputMint: USDC_MINT, outputMint: SOL_MINT, inAmount: "100000000",
              otherAmountThreshold: "1492500000", slippageBps: 50,
              outAmount: "1500000000",
              priceImpactPct: "0.0005",
              routePlan: [{ swapInfo: { label: "Raydium CLMM" } }],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (url.includes("/swap/v1/swap")) {
          return new Response(
            JSON.stringify({
              swapTransaction: validTxB64,
              lastValidBlockHeight: 480_300_000,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        const bodyText = typeof init?.body === "string" ? init.body : "";
        if (bodyText.includes("simulateTransaction")) {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              result: {
                context: { slot: 480_300_000 },
                value: {
                  err: null,
                  unitsConsumed: 108_400,
                  logs: [
                    `Program ${PROTOCOL_PROGRAM_IDS.jupiter.programId} invoke [1]`,
                    `Program ${PROTOCOL_PROGRAM_IDS.jupiter.programId} success`,
                  ],
                },
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response("unexpected", { status: 500 });
      });

    try {
      const req = new NextRequest("http://localhost:3000/api/protocol-tx", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          protocol: "jupiter",
          actionKind: "swap",
          userPublicKey: VALID_USER_PUBKEY,
          inputMint: USDC_MINT,
          outputMint: SOL_MINT,
          outputSymbol: "SOL",
          amountRaw: "100000000",
          slippageBps: 50,
        }),
      });
      const locked = await protocolTxPOST(req.clone() as NextRequest);
      expect(locked.status).toBe(403);
      expect((await locked.json()).code).toBe("SIMULATION_ONLY");
      expect(fetchSpy).not.toHaveBeenCalled();
      // Keep exercising the dormant builder/relay invariants behind the release gate.
      const gate = vi.spyOn(policy, "canSignMainnet").mockReturnValueOnce(true);
      const res = await protocolTxPOST(req).finally(() => gate.mockRestore());
      const json = await res.json();
      expect(res.status).toBe(200);
      expect(json.ok).toBe(true);
      expect(json.transactions).toHaveLength(1);
      expect(json.simulation.targetProgramInvoked).toBe(true);
      expect(json.simulation.programIdsInvoked).toContain(
        PROTOCOL_PROGRAM_IDS.jupiter.programId
      );
      const tx = VersionedTransaction.deserialize(
        Buffer.from(json.transactions[0].transactionBase64, "base64")
      );
      expect(tx.version).toBe(0);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

describe("Phase 3 Integration: sessionId isolation, normalizeWidget metadata, Undo/Redo & Structured Intent", () => {
  it("isolates sessionId across distinct client keys in /api/whiteboard-plan & session-store", async () => {
    clearHarnessSessionsForTest();
    resetRateLimitStore();
    const sharedSid = "shared-attack-sid-123";
    const clientA = hashClientKey("203.0.113.10");
    const clientB = hashClientKey("198.51.100.22");

    runWithSessionClientScope(clientA, () => {
      const sA = getOrCreateHarnessSession(sharedSid);
      recordSessionCalculation(sA.sessionId, "secret_A", "summaryA", { val: 42 });
    });

    runWithSessionClientScope(clientB, () => {
      const sB = getOrCreateHarnessSession(sharedSid);
      expect(sB.verifiedCalculations.length).toBe(0);
    });

    // Reject oversized / malformed POST to /api/whiteboard-plan cleanly
    const badPlanReq = new NextRequest("http://localhost:3000/api/whiteboard-plan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "" }),
    });
    const badPlanRes = await whiteboardPlanPOST(badPlanReq);
    expect(badPlanRes.status).toBe(400);
  });

  it("preserves full historical-backtest metadata through parseAndNormalizeGenUiAppSpec round-trip", () => {
    const longSource =
      "CoinGecko Pro 90d Daily OHLCV + PAXG Gold Benchmark (Verified On-Chain Mainnet Pool Snapshot)";
    const rawSpec = {
      version: "1.0",
      badge: "Test Backtest",
      subtitle: "Round-trip metadata check",
      inputs: [
        {
          key: "capitalUsd",
          label: "Capital",
          kind: "slider",
          min: 100,
          max: 50_000,
          step: 100,
          defaultValue: 5_000,
          unit: "$",
        },
      ],
      widgets: [
        {
          type: "historical-backtest",
          title: "90d Backtest",
          strategy: "wallet-rebalance",
          symbol: "SOL",
          source: longSource,
          isSyntheticFallback: true,
          defaultRangePct: 18,
          rebalanceDirection: "derisk-to-defense",
          candles: [
            { t: 1_700_000_000, d: "Day 1", c: 60 },
            { t: 1_700_086_400, d: "Day 2", c: 63 },
            { t: 1_700_172_800, d: "Day 3", c: 61.5 },
          ],
        },
      ],
    };

    const normalized = parseAndNormalizeGenUiAppSpec(rawSpec);
    expect(normalized).not.toBeNull();
    const hb = normalized?.widgets.find((w) => w.type === "historical-backtest");
    expect(hb && hb.type === "historical-backtest").toBe(true);
    if (hb && hb.type === "historical-backtest") {
      expect(hb.isSyntheticFallback).toBe(true);
      expect(hb.defaultRangePct).toBe(18);
      expect(hb.rebalanceDirection).toBe("derisk-to-defense");
      expect(hb.source).toBe(longSource);
    }
  });

  it("enforces 5-snapshot cap on Undo/Redo, grounds shock-row patch replies, and localizes dynamic columns VI <-> EN", () => {
    const pricedEvidence: GatheredEvidence = {
      pools: [SOL_POOL, PAXG_POOL],
      primaryPool: SOL_POOL,
      risk: null,
      jupiter: null,
      volatility: null,
    };
    const clmmIr = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 5_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -30, maxPct: 40 },
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [
        { id: "lp_sol", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, funding: { source: "wallet", weightPct: 100 } },
      ],
    }).ir!;
    const baseSpec = compileStrategyIR(clmmIr, pricedEvidence).spec;

    // 1. Test 5-snapshot history cap + Undo/Redo transitions
    let history = createEmptySpecHistory();
    let current = baseSpec;
    for (let i = 1; i <= 7; i += 1) {
      const next = { ...current, badge: `Version ${i}` };
      history = pushSpecHistorySnapshot(history, current);
      current = next;
    }
    expect(history.pastSpecs.length).toBe(GENUI_SPEC_HISTORY_LIMIT);
    expect(history.pastSpecs.length).toBe(5);
    expect(history.futureSpecs.length).toBe(0);

    const undone = undoSpecHistory(history, current);
    expect(undone.nextSpec).not.toBeNull();
    expect(undone.nextSpec!.badge).toBe("Version 6");
    expect(undone.history.futureSpecs.length).toBe(1);

    const redone = redoSpecHistory(undone.history, undone.nextSpec!);
    expect(redone.nextSpec).not.toBeNull();
    expect(redone.nextSpec!.badge).toBe("Version 7");

    // 2. Test 0ms shock-row local patch reply grounding (quotes -55%, NEVER 0%)
    const tableIdx = baseSpec.widgets.findIndex((w) => w.type === "scenario-table");
    expect(tableIdx).toBeGreaterThanOrEqual(0);
    const patched = tryApplyLocalGenUiPatch(
      baseSpec,
      {
        id: `widget-${tableIdx}`,
        kind: "scenario-table",
        label: "Bảng sốc giá",
        shortTypeLabel: "Bảng sốc giá",
        contextSnippet: "Bảng sốc giá",
        widgetIndex: tableIdx,
      },
      "thêm dòng sốc -55%",
      null,
      true
    );
    expect(patched.applied).toBe(true);
    if (!patched.applied) throw new Error("Expected local shock-row patch to apply");
    expect(patched.summaryVi ?? patched.summary).toContain("-55");
    expect(patched.summaryVi ?? patched.summary).not.toContain("0.0% (Hiện tại)");

    // 3. Test bidirectional VI <-> EN dynamic column label localization
    const withVndSpec = {
      ...patched.nextSpec,
      widgets: patched.nextSpec.widgets.map((w, idx) =>
        idx === tableIdx && w.type === "scenario-table"
          ? {
              ...w,
              columns: [
                ...w.columns,
                { label: "Lãi/Lỗ (VND)", formula: "0", format: "vnd" as const },
                { label: "ROI (%)", formula: "0", format: "pct_signed" as const },
              ],
            }
          : w
      ),
    };
    const enSpec = localizeGenUiSpec(withVndSpec, "en");
    const enTable = enSpec.widgets[tableIdx];
    expect(enTable.type === "scenario-table").toBe(true);
    if (enTable.type === "scenario-table") {
      expect(enTable.columns.some((c) => /PnL \(VND\)/i.test(c.label))).toBe(true);
      expect(enTable.columns.some((c) => /ROI \(%\)/i.test(c.label))).toBe(true);
    }
    const backToVi = localizeGenUiSpec(enSpec, "vi");
    const viTable = backToVi.widgets[tableIdx];
    if (viTable.type === "scenario-table") {
      expect(viTable.columns.some((c) => /Lãi\/Lỗ \(VND\)|PnL \(VND\)/i.test(c.label))).toBe(true);
    }
  });

  it("validates StrategyIRSchema for loss-budget strategies safely", () => {
    const validated = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 12_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 14,
      shockRange: { minPct: -45, maxPct: 30 },
      maxLossUsd: 1_800,
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [
        { id: "lp_sol", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 20, upperPct: 20, funding: { source: "wallet", weightPct: 50 } },
        { id: "res_usdc", kind: "reserve", asset: "USDC", funding: { source: "wallet", weightPct: 50 } },
      ],
    });
    expect(validated.ok).toBe(true);
    expect(validated.ir?.horizonDays).toBe(14);
    expect(validated.ir?.maxLossUsd).toBe(1_800);
    expect(validated.ir?.shockRange.minPct).toBe(-45);
  });
});

describe("Mainnet Security & Correctness Regressions (HIGH-1/2/3, LOW-4, MEDIUM-2)", () => {
  it("HIGH-1: uses live USD spot price ($150) on non-USD Meteora/CLMM pairs like SOL/jitoSOL (spotPrice=0.80) and inverts weights for USDC-base pools", () => {
    // Non-USD pair (SOL/jitoSOL): pool spotPrice is 0.80 jitoSOL per SOL, NOT $0.80 USD!
    const solJitoUsd = computeClmmDepositTokenASpotUsd({
      mintA: SOL_MINT,
      mintB: JITOSOL_MINT,
      poolSpotPrice: 0.8,
      livePriceAUsd: 150,
    });
    expect(solJitoUsd).toBe(150);
    expect(solJitoUsd).not.toBe(0.8);

    // Without livePriceAUsd, non-USD pool MUST NOT fall back to poolSpotPrice (0.80)
    const missingLive = computeClmmDepositTokenASpotUsd({
      mintA: SOL_MINT,
      mintB: JITOSOL_MINT,
      poolSpotPrice: 0.8,
    });
    expect(missingLive).toBe(0);

    // USD-quoted pool (SOL/USDC): poolSpotPrice IS USD per SOL
    const solUsdcUsd = computeClmmDepositTokenASpotUsd({
      mintA: SOL_MINT,
      mintB: USDC_MINT,
      poolSpotPrice: 150,
      livePriceAUsd: 149,
    });
    expect(solUsdcUsd).toBe(150);

    // Inverted stable-base pool (USDC/SOL): tokenA is $1 and receives quote weight (1 - baseWeight)
    const invUsd = computeClmmDepositTokenASpotUsd({
      mintA: USDC_MINT,
      mintB: SOL_MINT,
      poolSpotPrice: 1 / 150,
      livePriceAUsd: 1,
    });
    expect(invUsd).toBe(1);

    const expectedBaseWeight = computeClmmBaseWeight(10, 30);
    const invWeights = computeClmmTokenADepositWeight({
      mintA: USDC_MINT,
      mintB: SOL_MINT,
      lowerPct: 10,
      upperPct: 30,
    });
    expect(invWeights.isInvertedStableBase).toBe(true);
    expect(invWeights.baseWeight).toBeCloseTo(expectedBaseWeight, 6);
    expect(invWeights.tokenAWeight).toBeCloseTo(1 - expectedBaseWeight, 6);

    const normalWeights = computeClmmTokenADepositWeight({
      mintA: SOL_MINT,
      mintB: USDC_MINT,
      lowerPct: 10,
      upperPct: 30,
    });
    expect(normalWeights.isInvertedStableBase).toBe(false);
    expect(normalWeights.tokenAWeight).toBeCloseTo(expectedBaseWeight, 6);
  });

  it("HIGH-2: GET /api/solana-confirm returns 'expired' when getSignatureStatuses is null and getBlockHeight exceeds lastValidBlockHeight", async () => {
    resetRateLimitStore();
    const validSig = "5".repeat(88);
    let mockBlockHeight = 105;

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (_input, init) => {
        const bodyText = typeof init?.body === "string" ? init.body : "";
        if (bodyText.includes("getSignatureStatuses")) {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              result: { context: { slot: 500_000 }, value: [null] },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (bodyText.includes("getBlockHeight")) {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 2,
              result: mockBlockHeight,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response("unexpected", { status: 500 });
      });

    try {
      // 1) Block height 105 > lastValidBlockHeight 100 -> expired
      const expiredReq = new NextRequest(
        `http://localhost:3000/api/solana-confirm?signature=${validSig}&lastValidBlockHeight=100`
      );
      const expiredRes = await solanaConfirmGET(expiredReq);
      const expiredJson = await expiredRes.json();
      expect(expiredRes.status).toBe(200);
      expect(expiredJson.status).toBe("expired");
      expect(expiredJson.currentBlockHeight).toBe(105);
      expect(expiredJson.err).toMatch(/Blockhash expired/i);

      // 2) Block height 95 <= lastValidBlockHeight 100 -> pending
      mockBlockHeight = 95;
      const pendingReq = new NextRequest(
        `http://localhost:3000/api/solana-confirm?signature=${validSig}&lastValidBlockHeight=100`
      );
      const pendingRes = await solanaConfirmGET(pendingReq);
      const pendingJson = await pendingRes.json();
      expect(pendingRes.status).toBe(200);
      expect(pendingJson.status).toBe("pending");
      expect(pendingJson.currentBlockHeight).toBe(95);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("HIGH-3 & LOW-4: buildJitoProtocolTx rejects non-jitoSOL mints with INVALID_PAIR; Marinade/mSOL routes via Jupiter swap, Marginfi/Drift never emit Kamino, and split-principal links step_lp dependency", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      // 1a) Jito stake rejects mSOL outputMint immediately with INVALID_PAIR (zero RPC calls)
      const badStake = await buildJitoProtocolTx({
        protocol: "jito",
        actionKind: "stake",
        userPublicKey: VALID_USER_PUBKEY,
        inputMint: SOL_MINT,
        outputMint: MSOL_MINT,
        amountUsd: 100,
        slippageBps: 100,
        priorityFeeTier: "auto",
        jitoMev: false,
        riskOverrideConfirmed: false,
        dryRunMode: true,
      });
      expect(badStake.ok).toBe(false);
      expect(badStake.code).toBe("INVALID_PAIR");
      expect(badStake.error).toContain("jitoSOL");

      // 1b) Jito unstake rejects mSOL inputMint immediately with INVALID_PAIR
      const badUnstake = await buildJitoProtocolTx({
        protocol: "jito",
        actionKind: "unstake",
        userPublicKey: VALID_USER_PUBKEY,
        inputMint: MSOL_MINT,
        outputMint: SOL_MINT,
        amountUsd: 100,
        slippageBps: 100,
        priorityFeeTier: "auto",
        jitoMev: false,
        riskOverrideConfirmed: false,
        dryRunMode: true,
      });
      expect(badUnstake.ok).toBe(false);
      expect(badUnstake.code).toBe("INVALID_PAIR");
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }

    const pricedEvidence: GatheredEvidence = {
      pools: [SOL_POOL, PAXG_POOL],
      primaryPool: SOL_POOL,
      risk: null,
      jupiter: null,
      volatility: null,
    };

    // 2) Marinade/mSOL leg MUST NOT emit protocol: "jito" (uses Jupiter swap SOL -> mSOL)
    const msolIr = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 100, denomination: "token", symbol: "SOL" },
      horizonDays: 30,
      shockRange: { minPct: -35, maxPct: 50 },
      wantsBacktest90d: false,
      leverageAllowed: true,
      legs: [
        { id: "stake", kind: "stake", protocol: "marinade", inputAsset: "SOL", outputAsset: "mSOL", apyPct: 7, funding: { source: "wallet", weightPct: 100 } },
        { id: "borrow", kind: "borrow", protocol: "kamino", collateralLegId: "stake", borrowAsset: "USDC", ltvPct: 40, borrowAprPct: 8 },
        { id: "lp", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, swapRatioToBasePct: 50, funding: { source: "leg", legId: "borrow", sharePct: 100 } },
      ],
    }).ir!;
    const msolBuilt = compileStrategyIR(msolIr, pricedEvidence);
    const msolStakeStep = msolBuilt.spec.executionSteps?.find(
      (s) => s.id === "step_stake"
    );
    expect(msolStakeStep).toBeDefined();
    expect(msolStakeStep?.protocol).toBe("jupiter");
    expect(msolStakeStep?.action).toBe("swap");
    expect(msolStakeStep?.inputMint).toBe(SOL_MINT);
    expect(msolStakeStep?.outputMint).toBe(MSOL_MINT);
    expect(
      msolBuilt.spec.executionSteps?.some((s) => s.protocol === "jito")
    ).toBe(false);

    // 3) Marinade/mSOL leg in unleveraged multi-branch portfolio MUST NOT emit protocol: "jito"
    const mbMsolIr = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 10_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -35, maxPct: 50 },
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [
        { id: "stake_lst", kind: "stake", protocol: "marinade", inputAsset: "SOL", outputAsset: "mSOL", apyPct: 7, funding: { source: "wallet", weightPct: 50 } },
        { id: "lp_orca", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, funding: { source: "wallet", weightPct: 50 } },
      ],
    }).ir!;
    const mbMsol = compileStrategyIR(mbMsolIr, pricedEvidence);
    const mbStakeStep = mbMsol.spec.executionSteps?.find(
      (s) => s.id === "step_stake_lst"
    );
    expect(mbStakeStep).toBeDefined();
    expect(mbStakeStep?.protocol).toBe("jupiter");
    expect(mbStakeStep?.action).toBe("swap");
    expect(mbStakeStep?.inputMint).toBe(SOL_MINT);
    expect(mbStakeStep?.outputMint).toBe(MSOL_MINT);
    expect(mbMsol.spec.executionSteps?.some((s) => s.protocol === "jito")).toBe(
      false
    );

    // 4) Marginfi / Drift borrow leg MUST NOT emit protocol: "kamino" (uses advisory protocol: "reserve")
    const marginfiIr = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 100, denomination: "token", symbol: "SOL" },
      horizonDays: 30,
      shockRange: { minPct: -35, maxPct: 50 },
      wantsBacktest90d: false,
      leverageAllowed: true,
      legs: [
        { id: "col", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 100 } },
        { id: "borrow", kind: "borrow", protocol: "marginfi", collateralLegId: "col", borrowAsset: "USDC", ltvPct: 40, borrowAprPct: 8 },
        { id: "lp", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, swapRatioToBasePct: 50, funding: { source: "leg", legId: "borrow", sharePct: 100 } },
      ],
    }).ir!;
    const marginfiBuilt = compileStrategyIR(marginfiIr, pricedEvidence);
    const marginfiBorrowStep = marginfiBuilt.spec.executionSteps?.find(
      (s) => s.id === "step_borrow"
    );
    expect(marginfiBorrowStep).toBeDefined();
    expect(marginfiBorrowStep?.protocol).toBe("reserve");
    expect(marginfiBorrowStep?.deepLinkUrl).toContain("https://app.marginfi.com");
    expect(
      marginfiBuilt.spec.executionSteps?.some((s) => s.protocol === "kamino")
    ).toBe(false);

    const driftIr = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 100, denomination: "token", symbol: "SOL" },
      horizonDays: 30,
      shockRange: { minPct: -35, maxPct: 50 },
      wantsBacktest90d: false,
      leverageAllowed: true,
      legs: [
        { id: "col", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 100 } },
        { id: "borrow", kind: "borrow", protocol: "drift", collateralLegId: "col", borrowAsset: "USDC", ltvPct: 40, borrowAprPct: 8 },
        { id: "lp", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, swapRatioToBasePct: 50, funding: { source: "leg", legId: "borrow", sharePct: 100 } },
      ],
    }).ir!;
    const driftBuilt = compileStrategyIR(driftIr, pricedEvidence);
    const driftBorrowStep = driftBuilt.spec.executionSteps?.find(
      (s) => s.id === "step_borrow"
    );
    expect(driftBorrowStep?.protocol).toBe("reserve");
    expect(driftBorrowStep?.deepLinkUrl).toContain("https://app.drift.trade");
    expect(
      driftBuilt.spec.executionSteps?.some((s) => s.protocol === "kamino")
    ).toBe(false);

    // 5) LOW-4: Split-principal mode sets dependsOnStepIds on step_lp to upstream borrow + prep swap
    const splitIr = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 100, denomination: "token", symbol: "SOL" },
      horizonDays: 30,
      shockRange: { minPct: -35, maxPct: 50 },
      wantsBacktest90d: false,
      leverageAllowed: true,
      legs: [
        { id: "stake", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", apyPct: 7, funding: { source: "wallet", weightPct: 60 } },
        { id: "borrow", kind: "borrow", protocol: "kamino", collateralLegId: "stake", borrowAsset: "USDC", ltvPct: 40, borrowAprPct: 8 },
        { id: "lp", kind: "clmm-lp", dex: "raydium", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, funding: { source: "leg", legId: "borrow", sharePct: 100 } },
        { id: "spot_sol", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 40 } },
      ],
    }).ir!;
    const splitBuilt = compileStrategyIR(splitIr, pricedEvidence);
    const splitLpStep = splitBuilt.spec.executionSteps?.find(
      (s) => s.id === "step_lp"
    );
    expect(splitLpStep).toBeDefined();
    expect(splitLpStep?.dependsOnStepIds).toContain("step_borrow");
    expect(splitLpStep?.dependsOnStepIds).toContain("step_prep_lp");
  });

  it("MEDIUM-2: /api/whiteboard-plan rejects javascript: and data: URLs in ExecutionStepSpec deepLinkUrl", async () => {
    resetRateLimitStore();
    for (const maliciousUrl of [
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
    ]) {
      const req = new NextRequest("http://localhost:3000/api/whiteboard-plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt: "Analyze my SOL position",
          currentGraph: {
            nodes: [
              {
                id: "node_exec_1",
                kind: "execution-flow",
                title: "Exec Flow",
                poolAddress: "",
                executionFlowConfig: {
                  titleVi: "Flow",
                  titleEn: "Flow",
                  baseSymbol: "SOL",
                  baseMint: SOL_MINT,
                  poolAddress: "",
                  steps: [
                    {
                      id: "step_1",
                      stepNumber: 1,
                      protocol: "jupiter",
                      titleVi: "Swap",
                      titleEn: "Swap",
                      subtitleVi: "Swap",
                      subtitleEn: "Swap",
                      inputMint: USDC_MINT,
                      inputSymbol: "USDC",
                      outputMint: SOL_MINT,
                      outputSymbol: "SOL",
                      amountUsd: 100,
                      deepLinkUrl: maliciousUrl,
                      deepLinkLabel: "Jupiter",
                    },
                  ],
                },
              },
            ],
            edges: [],
          },
        }),
      });
      const res = await whiteboardPlanPOST(req);
      const json = await res.json();
      expect(res.status, `must reject ${maliciousUrl}`).toBe(400);
      expect(String(json.error)).toMatch(/deepLinkUrl/i);
    }
  });
});

describe("Mainnet Backend Hardening Regressions (HIGH-1/2/3/4 & MEDIUM-1/2/4)", () => {
  it("HIGH-1 & HIGH-4: ProtocolTxRequestSchema accepts 'kamino-collateral' (normalizing to 'kamino-borrow') and optional collateralAmountUsd", () => {
    const parsed = ProtocolTxRequestSchema.safeParse({
      protocol: "kamino",
      actionKind: "kamino-collateral",
      userPublicKey: VALID_USER_PUBKEY,
      inputMint: SOL_MINT,
      outputMint: USDC_MINT,
      amountUsd: 400,
      borrowAmountUsd: 400,
      collateralAmountUsd: 1_250,
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.actionKind).toBe("kamino-borrow");
      expect(parsed.data.collateralAmountUsd).toBe(1_250);
    }

    // Rejects non-positive or oversized collateralAmountUsd
    expect(
      ProtocolTxRequestSchema.safeParse({
        protocol: "kamino",
        actionKind: "kamino-collateral",
        userPublicKey: VALID_USER_PUBKEY,
        collateralAmountUsd: 0,
      }).success
    ).toBe(false);
    expect(
      ProtocolTxRequestSchema.safeParse({
        protocol: "kamino",
        actionKind: "kamino-collateral",
        userPublicKey: VALID_USER_PUBKEY,
        collateralAmountUsd: 100_000_001,
      }).success
    ).toBe(false);
  });

  it("HIGH-3: buildJitoProtocolTx rejects non-SOL inputMint on stake and non-SOL outputMint on unstake with INVALID_PAIR", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      const badStakeInput = await buildJitoProtocolTx({
        protocol: "jito",
        actionKind: "stake",
        userPublicKey: VALID_USER_PUBKEY,
        inputMint: USDC_MINT,
        outputMint: JITOSOL_MINT,
        amountUsd: 100,
        slippageBps: 100,
        priorityFeeTier: "auto",
        jitoMev: false,
        riskOverrideConfirmed: false,
        dryRunMode: true,
      });
      expect(badStakeInput.ok).toBe(false);
      expect(badStakeInput.code).toBe("INVALID_PAIR");
      expect(badStakeInput.error).toMatch(/native SOL input/i);

      const badUnstakeOutput = await buildJitoProtocolTx({
        protocol: "jito",
        actionKind: "unstake",
        userPublicKey: VALID_USER_PUBKEY,
        inputMint: JITOSOL_MINT,
        outputMint: USDC_MINT,
        amountUsd: 100,
        slippageBps: 100,
        priorityFeeTier: "auto",
        jitoMev: false,
        riskOverrideConfirmed: false,
        dryRunMode: true,
      });
      expect(badUnstakeOutput.ok).toBe(false);
      expect(badUnstakeOutput.code).toBe("INVALID_PAIR");
      expect(badUnstakeOutput.error).toMatch(/outputs native SOL/i);

      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("HIGH-2: buildJitoProtocolTx fails closed with PRICE_UNAVAILABLE when live SOL price fetch returns 503 (never divides by hardcoded $100)", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response("Service Unavailable", { status: 503 }));

    try {
      const res = await buildJitoProtocolTx({
        protocol: "jito",
        actionKind: "stake",
        userPublicKey: VALID_USER_PUBKEY,
        inputMint: SOL_MINT,
        outputMint: JITOSOL_MINT,
        amountUsd: 250,
        slippageBps: 100,
        priorityFeeTier: "auto",
        jitoMev: false,
        riskOverrideConfirmed: false,
        dryRunMode: true,
      });
      expect(res.ok).toBe(false);
      expect(res.code).toBe("PRICE_UNAVAILABLE");
      expect(res.transactions).toHaveLength(0);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("MEDIUM-2: POST /api/solana-send forces skipPreflight: false even when caller sends skipPreflight: true", async () => {
    resetRateLimitStore();
    const signer = Keypair.generate();
    const msg = new TransactionMessage({
      payerKey: signer.publicKey,
      recentBlockhash: "11111111111111111111111111111111",
      instructions: [
        SystemProgram.transfer({
          fromPubkey: signer.publicKey,
          toPubkey: Keypair.generate().publicKey,
          lamports: 1_000,
        }),
      ],
    }).compileToV0Message();
    const signedTx = new VersionedTransaction(msg);
    signedTx.sign([signer]);
    const signedTransactionBase64 = Buffer.from(signedTx.serialize()).toString(
      "base64"
    );

    const capturedBodies: Array<{
      method?: string;
      params?: [string, { skipPreflight?: boolean }];
    }> = [];
    const fakeSig = "5".repeat(88);
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (_input, init) => {
        if (typeof init?.body === "string") {
          capturedBodies.push(JSON.parse(init.body));
        }
        return new Response(
          JSON.stringify({ jsonrpc: "2.0", id: 1, result: fakeSig }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      });

    try {
      const req = new NextRequest("http://localhost:3000/api/solana-send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          signedTransactionBase64,
          skipPreflight: true,
        }),
      });
      const locked = await solanaSendPOST(req.clone() as NextRequest);
      expect(locked.status).toBe(403);
      expect((await locked.json()).code).toBe("SIMULATION_ONLY");
      expect(fetchSpy).not.toHaveBeenCalled();
      // Keep exercising the dormant builder/relay invariants behind the release gate.
      const gate = vi.spyOn(policy, "canSignMainnet").mockReturnValueOnce(true);
      const res = await solanaSendPOST(req).finally(() => gate.mockRestore());
      const json = await res.json();
      expect(res.status).toBe(200);
      expect(json.ok).toBe(true);
      expect(json.signature).toBe(fakeSig);
      expect(capturedBodies).toHaveLength(1);
      expect(capturedBodies[0].method).toBe("sendTransaction");
      expect(capturedBodies[0].params?.[1]?.skipPreflight).toBe(false);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("MEDIUM-4: /api/jupiter-swap and buildJupiterProtocolTx reject malicious swapTransaction with extra unauthorized required signer or altered feePayer", async () => {
    resetRateLimitStore();
    const userPk = new PublicKey(VALID_USER_PUBKEY);
    const attackerPk = Keypair.generate().publicKey;

    const extraSignerTx = new VersionedTransaction(
      new TransactionMessage({
        payerKey: userPk,
        recentBlockhash: "11111111111111111111111111111111",
        instructions: [
          SystemProgram.transfer({
            fromPubkey: userPk,
            toPubkey: attackerPk,
            lamports: 1_000,
          }),
          SystemProgram.transfer({
            fromPubkey: attackerPk,
            toPubkey: userPk,
            lamports: 1_000,
          }),
        ],
      }).compileToV0Message()
    );
    const extraSignerB64 = Buffer.from(extraSignerTx.serialize()).toString(
      "base64"
    );

    const alteredFeePayerTx = new VersionedTransaction(
      new TransactionMessage({
        payerKey: attackerPk,
        recentBlockhash: "11111111111111111111111111111111",
        instructions: [
          SystemProgram.transfer({
            fromPubkey: attackerPk,
            toPubkey: userPk,
            lamports: 1_000,
          }),
        ],
      }).compileToV0Message()
    );
    const alteredFeePayerB64 = Buffer.from(
      alteredFeePayerTx.serialize()
    ).toString("base64");

    let activeMaliciousTxB64 = extraSignerB64;
    let simulateCalls = 0;

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/swap/v1/quote")) {
          return new Response(
            JSON.stringify({
              inputMint: USDC_MINT, outputMint: SOL_MINT, inAmount: "100000000",
              otherAmountThreshold: "1492500000", slippageBps: 50,
              outAmount: "1500000000",
              priceImpactPct: "0.0005",
              routePlan: [{ swapInfo: { label: "Orca Whirlpool" } }],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (url.includes("/swap/v1/swap")) {
          return new Response(
            JSON.stringify({
              swapTransaction: activeMaliciousTxB64,
              lastValidBlockHeight: 480_500_000,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        const bodyText = typeof init?.body === "string" ? init.body : "";
        if (bodyText.includes("simulateTransaction")) {
          simulateCalls += 1;
        }
        return new Response("unexpected", { status: 500 });
      });

    try {
      // 1) POST /api/jupiter-swap rejects extra unauthorized signer with 502 UNEXPECTED_SIGNER before simulation
      activeMaliciousTxB64 = extraSignerB64;
      const swapReq = new NextRequest("http://localhost:3000/api/jupiter-swap", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          inputMint: USDC_MINT,
          outputMint: SOL_MINT,
          amountRaw: "100000000",
          slippageBps: 50,
          userPublicKey: VALID_USER_PUBKEY,
          outputSymbol: "SOL",
          expectedOutAmountRaw: "1500000000", minimumOutAmountRaw: "1492500000",
        }),
      });
      const swapRes = await jupiterSwapPOST(swapReq);
      const swapJson = await swapRes.json();
      expect(swapRes.status).toBe(502);
      expect(swapJson.code).toBe("UNEXPECTED_SIGNER");
      expect(simulateCalls).toBe(0);

      // 2) POST /api/jupiter-swap rejects altered feePayer with 502 UNEXPECTED_SIGNER before simulation
      activeMaliciousTxB64 = alteredFeePayerB64;
      const feePayerReq = new NextRequest(
        "http://localhost:3000/api/jupiter-swap",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            inputMint: USDC_MINT,
            outputMint: SOL_MINT,
            amountRaw: "100000000",
            slippageBps: 50,
            userPublicKey: VALID_USER_PUBKEY,
            outputSymbol: "SOL",
            expectedOutAmountRaw: "1500000000", minimumOutAmountRaw: "1492500000",
          }),
        }
      );
      const feePayerRes = await jupiterSwapPOST(feePayerReq);
      const feePayerJson = await feePayerRes.json();
      expect(feePayerRes.status).toBe(502);
      expect(feePayerJson.code).toBe("UNEXPECTED_SIGNER");
      expect(simulateCalls).toBe(0);

      // 3) buildJupiterProtocolTx rejects extra unauthorized signer with UNEXPECTED_SIGNER before simulation
      activeMaliciousTxB64 = extraSignerB64;
      const builderRes = await buildJupiterProtocolTx({
        protocol: "jupiter",
        actionKind: "swap",
        userPublicKey: VALID_USER_PUBKEY,
        inputMint: USDC_MINT,
        outputMint: SOL_MINT,
        outputSymbol: "SOL",
        amountRaw: "100000000",
        slippageBps: 50,
        priorityFeeTier: "auto",
        jitoMev: false,
        riskOverrideConfirmed: false,
        dryRunMode: false,
      });
      expect(builderRes.ok).toBe(false);
      expect(builderRes.code).toBe("UNEXPECTED_SIGNER");
      expect(builderRes.transactions).toHaveLength(0);
      expect(simulateCalls).toBe(0);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

describe("Track B Wave 2/4 Hardening: Multi-TX Sim, Meteora Clamping, Fail-Closed Decimals, Slippage & Proxy Rate-Limit", () => {
  it("P0-5: computeMeteoraDlmmBinRange computes exact clamped [-3.15%, +2.74%] bounds at maxSpan=60 with honest warnings", () => {
    const clamped = computeMeteoraDlmmBinRange({
      activeBinId: 1_000,
      binStep: 10,
      lowerPct: 15,
      upperPct: 15,
      isInvertedStableBase: false,
      maxBinsPerPosition: 69,
    });
    expect(clamped.wasClamped).toBe(true);
    expect(clamped.maxSpan).toBe(60);
    expect(clamped.lowerBins).toBe(32);
    expect(clamped.upperBins).toBe(27);
    expect(clamped.minBinId).toBe(968);
    expect(clamped.maxBinId).toBe(1_027);
    expect(clamped.actualRangeLowPct).toBeCloseTo(3.15, 2);
    expect(clamped.actualRangeHighPct).toBeCloseTo(2.74, 2);
    expect(clamped.warningEn).toContain("-3.15%");
    expect(clamped.warningEn).toContain("+2.74%");
    expect(clamped.warningVi).toContain("-3.15%");
    expect(clamped.warningVi).toContain("+2.74%");

    // Range that fits inside maxSpan=60 is NOT clamped and emits no warning
    const unclamped = computeMeteoraDlmmBinRange({
      activeBinId: 1_000,
      binStep: 10,
      lowerPct: 2,
      upperPct: 2,
      isInvertedStableBase: false,
      maxBinsPerPosition: 69,
    });
    expect(unclamped.wasClamped).toBe(false);
    expect(unclamped.warningEn).toBeNull();
    expect(unclamped.warningVi).toBeNull();
    expect(unclamped.actualRangeLowPct).toBeCloseTo(2, 1);
    expect(unclamped.actualRangeHighPct).toBeCloseTo(2, 1);

    // Inverted stable-base pool (e.g. USDC/SOL) maps upperBins -> actualRangeLowPct and lowerBins -> actualRangeHighPct
    const inverted = computeMeteoraDlmmBinRange({
      activeBinId: 1_000,
      binStep: 10,
      lowerPct: 15,
      upperPct: 15,
      isInvertedStableBase: true,
      maxBinsPerPosition: 69,
    });
    expect(inverted.wasClamped).toBe(true);
    expect(inverted.actualRangeLowPct).toBeGreaterThan(2.5);
    expect(inverted.actualRangeLowPct).toBeLessThan(3.5);
    expect(inverted.actualRangeHighPct).toBeGreaterThan(2.5);
    expect(inverted.actualRangeHighPct).toBeLessThan(3.5);
  });

  it("P1-6: resolveMintDecimalsOnChain fails closed (never silently defaults to 6) for unlisted mints when RPC fails", async () => {
    const unlistedMint = Keypair.generate().publicKey.toBase58();
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response("RPC unavailable", { status: 503 }));
    try {
      await expect(resolveMintDecimalsOnChain(unlistedMint)).rejects.toThrow(
        /refusing unsafe 6-decimal fallback/i
      );
      // Canonical known mints still resolve cleanly
      expect(await resolveMintDecimalsOnChain(SOL_MINT)).toBe(9);
      expect(await resolveMintDecimalsOnChain(USDC_MINT)).toBe(6);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("P1-6: CLMM slippage respects 50 bps / 20 bps (clamped 10..500) and inputAmountUi never doubles amountUsd", () => {
    expect(normalizeClmmSlippageBps(50)).toBe(50);
    expect(normalizeClmmSlippageBps(20)).toBe(20);
    expect(normalizeClmmSlippageBps(5)).toBe(10);
    expect(normalizeClmmSlippageBps(1200)).toBe(500);
    expect(normalizeClmmSlippageBps(undefined)).toBe(100);

    // When both amountUsd ($1,000) and inputAmountUi (10 SOL @ $100 = $1,000 total) are passed,
    // tokenA leg is capped to amountUsd * tokenAWeight / spotUsd (~4.64 SOL), NOT 10 SOL (~$2,155 total!)
    const weight = computeClmmBaseWeight(15, 15);
    const capped = resolveDesiredClmmTokenAUi({
      reqAmountUsd: 1_000,
      reqInputAmountUi: 10,
      reqInputMint: SOL_MINT,
      tokenAMint: SOL_MINT,
      tokenASpotUsd: 100,
      tokenAWeight: weight,
    });
    expect(capped).toBeCloseTo((1_000 * weight) / 100, 4);
    expect(capped).toBeLessThan(5);

    // Smaller explicit token balance (2 SOL < 4.64 SOL cap) is preserved intact
    const smaller = resolveDesiredClmmTokenAUi({
      reqAmountUsd: 1_000,
      reqInputAmountUi: 2,
      reqInputMint: SOL_MINT,
      tokenAMint: SOL_MINT,
      tokenASpotUsd: 100,
      tokenAWeight: weight,
    });
    expect(smaller).toBe(2);
  });

  it("P0-4: verifyKaminoSplitTransactions validates & simulates TX #2, allows missing-obligation setup dependency with warning, and fails closed on other TX #2 errors", async () => {
    const userPubkey = new PublicKey(VALID_USER_PUBKEY);
    const kaminoPid = new PublicKey(PROTOCOL_PROGRAM_IDS.kamino.programId);
    const mainTx = new VersionedTransaction(
      new TransactionMessage({
        payerKey: userPubkey,
        recentBlockhash: "11111111111111111111111111111111",
        instructions: [
          new TransactionInstruction({
            programId: kaminoPid,
            keys: [{ pubkey: userPubkey, isSigner: true, isWritable: true }],
            data: Buffer.from([1, 2, 3]),
          }),
        ],
      }).compileToV0Message()
    );
    const mainBytes = mainTx.serialize();
    const mainTxBase64 = Buffer.from(mainBytes).toString("base64");
    const setupTxBase64 = mainTxBase64;

    const okSetupSim = {
      ok: true,
      rpcErr: null,
      errSummary: null,
      slot: 300_000_000,
      unitsConsumed: 55_000,
      programsInvoked: [PROTOCOL_PROGRAM_IDS.kamino.label],
      programIdsInvoked: [PROTOCOL_PROGRAM_IDS.kamino.programId],
      logs: [`Program ${PROTOCOL_PROGRAM_IDS.kamino.programId} invoke [1]`],
      targetProgramId: PROTOCOL_PROGRAM_IDS.kamino.programId,
      targetProgramInvoked: true,
      rpcEndpointLabel: "test-rpc",
    };

    // 1) TX #2 fails specifically on uninitialized obligation (AccountNotInitialized / 3012) -> ok + tx2SimulatedAfterSetup + warning
    let simCallCount = 0;
    const setupDepRes = await verifyKaminoSplitTransactions({
      setupTxBase64,
      mainTx,
      mainBytes,
      mainTxBase64,
      combinedTx: null,
      combinedTxBase64: null,
      userPubkey,
      simulateFn: async () => {
        simCallCount += 1;
        if (simCallCount === 1) return okSetupSim;
        return {
          ...okSetupSim,
          ok: false,
          rpcErr: { InstructionError: [1, { Custom: 3012 }] },
          errSummary: "AnchorError caused by account: obligation. Error Code: AccountNotInitialized (3012)",
          logs: ["Program log: AnchorError caused by account: obligation. Error Code: AccountNotInitialized."],
        };
      },
    });
    expect(simCallCount).toBe(2);
    expect(setupDepRes.simulation.ok).toBe(true);
    expect(setupDepRes.simulation.rpcErr).toBeNull();
    expect(setupDepRes.tx2SimulatedAfterSetup).toBe(true);
    expect(setupDepRes.warningEn).toMatch(/TX #1.*confirmation/i);
    expect(setupDepRes.warnings.length).toBeGreaterThan(0);

    // 2) TX #2 fails on non-setup error (InsufficientFunds) -> MUST fail closed!
    simCallCount = 0;
    const nonSetupFailRes = await verifyKaminoSplitTransactions({
      setupTxBase64,
      mainTx,
      mainBytes,
      mainTxBase64,
      combinedTx: null,
      combinedTxBase64: null,
      userPubkey,
      simulateFn: async () => {
        simCallCount += 1;
        if (simCallCount === 1) return okSetupSim;
        return {
          ...okSetupSim,
          ok: false,
          rpcErr: { InstructionError: [2, { Custom: 1 }] },
          errSummary: "Error: insufficient funds (0x1)",
          logs: ["Program log: Error: insufficient funds"],
        };
      },
    });
    expect(simCallCount).toBe(2);
    expect(nonSetupFailRes.simulation.ok).toBe(false);
    expect(nonSetupFailRes.tx2SimulatedAfterSetup).toBe(false);
  });

  it("P0-4: simulateMultiTxBundle simulates ALL withdraw TXs, aggregates CU, allows TX #2 ClosePositionNotEmpty dependency, and fails closed on non-state errors", async () => {
    const txB64 = makeValidEmptyV0TxBase64();
    const orcaPid = PROTOCOL_PROGRAM_IDS.orca.programId;
    const bundle = [
      {
        transactionBase64: txB64,
        labelVi: "Rút LP (1/2)",
        labelEn: "Withdraw LP (1/2)",
        lastValidBlockHeight: 500_000,
        requiredClientSigners: [],
        positionMint: null,
      },
      {
        transactionBase64: txB64,
        labelVi: "Đóng LP (2/2)",
        labelEn: "Close LP (2/2)",
        lastValidBlockHeight: 500_000,
        requiredClientSigners: [],
        positionMint: null,
      },
    ];

    // 1) TX #0 ok + TX #1 fails on ClosePositionNotEmpty -> ok with aggregated CU + clear dependency warning
    let idx = 0;
    const depBundleRes = await simulateMultiTxBundle({
      compiledTxs: bundle,
      targetProgramId: orcaPid,
      protocolLabel: PROTOCOL_PROGRAM_IDS.orca.label,
      simulateFn: async () => {
        const cur = idx++;
        if (cur === 0) {
          return {
            ok: true,
            rpcErr: null,
            errSummary: null,
            slot: 400_001,
            unitsConsumed: 80_000,
            programsInvoked: ["Orca Whirlpool"],
            programIdsInvoked: [orcaPid],
            logs: [`Program ${orcaPid} invoke [1]`],
            targetProgramId: orcaPid,
            targetProgramInvoked: true,
            rpcEndpointLabel: "test-rpc",
          };
        }
        return {
          ok: false,
          rpcErr: { InstructionError: [0, { Custom: 6005 }] },
          errSummary: "ClosePositionNotEmpty (Custom: 6005)",
          slot: 400_001,
          unitsConsumed: 22_000,
          programsInvoked: ["Orca Whirlpool"],
          programIdsInvoked: [orcaPid],
          logs: ["Program log: Error Code: ClosePositionNotEmpty"],
          targetProgramId: orcaPid,
          targetProgramInvoked: true,
          rpcEndpointLabel: "test-rpc",
        };
      },
    });
    expect(idx).toBe(2);
    expect(depBundleRes.simulation.ok).toBe(true);
    expect(depBundleRes.simulation.unitsConsumed).toBe(102_000);
    expect(depBundleRes.dependentTxIndices).toEqual([1]);
    expect(depBundleRes.warningEn).toMatch(/TX #2.*TX #1/i);

    // 2) TX #0 ok + TX #1 fails on InvalidInstructionData -> MUST fail closed!
    idx = 0;
    const failBundleRes = await simulateMultiTxBundle({
      compiledTxs: bundle,
      targetProgramId: orcaPid,
      protocolLabel: PROTOCOL_PROGRAM_IDS.orca.label,
      simulateFn: async () => {
        const cur = idx++;
        if (cur === 0) {
          return {
            ok: true,
            rpcErr: null,
            errSummary: null,
            slot: 400_002,
            unitsConsumed: 80_000,
            programsInvoked: ["Orca Whirlpool"],
            programIdsInvoked: [orcaPid],
            logs: [`Program ${orcaPid} invoke [1]`],
            targetProgramId: orcaPid,
            targetProgramInvoked: true,
            rpcEndpointLabel: "test-rpc",
          };
        }
        return {
          ok: false,
          rpcErr: { InstructionError: [0, "InvalidInstructionData"] },
          errSummary: "InvalidInstructionData",
          slot: 400_002,
          unitsConsumed: 12_000,
          programsInvoked: ["Orca Whirlpool"],
          programIdsInvoked: [orcaPid],
          logs: ["Program failed: invalid instruction data"],
          targetProgramId: orcaPid,
          targetProgramInvoked: true,
          rpcEndpointLabel: "test-rpc",
        };
      },
    });
    expect(idx).toBe(2);
    expect(failBundleRes.simulation.ok).toBe(false);
    expect(failBundleRes.simulation.errSummary).toMatch(/TX #2\/2.*InvalidInstructionData/i);
  });

  it("P0-6: rate-limit getClientIp auto-detects Cloud Run, Fly.io, Render & Railway with anti-spoofing and warns once in production if unconfigured", () => {
    const savedEnv = {
      TRUST_PROXY_PLATFORM: process.env.TRUST_PROXY_PLATFORM,
      VERCEL: process.env.VERCEL,
      K_SERVICE: process.env.K_SERVICE,
      FLY_APP_NAME: process.env.FLY_APP_NAME,
      RENDER: process.env.RENDER,
      RAILWAY_ENVIRONMENT: process.env.RAILWAY_ENVIRONMENT,
      NODE_ENV: process.env.NODE_ENV,
    };
    const clearProxyEnv = () => {
      delete process.env.TRUST_PROXY_PLATFORM;
      delete process.env.VERCEL;
      delete process.env.K_SERVICE;
      delete process.env.FLY_APP_NAME;
      delete process.env.RENDER;
      delete process.env.RAILWAY_ENVIRONMENT;
    };

    const reqWithSpoofedXff = {
      headers: new Headers({
        "x-forwarded-for": "1.1.1.1, 203.0.113.88, 10.0.0.5",
        "fly-client-ip": "198.51.100.44",
      }),
    };

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      // Cloud Run auto-detection uses rightmost public XFF hop (defeats spoofed leftmost 1.1.1.1)
      clearProxyEnv();
      process.env.K_SERVICE = "daneon-web";
      expect(getClientIp(reqWithSpoofedXff)).toBe("203.0.113.88");

      // Explicit TRUST_PROXY_PLATFORM=none overrides auto-detection
      process.env.TRUST_PROXY_PLATFORM = "none";
      expect(getClientIp(reqWithSpoofedXff)).toBe("127.0.0.1");

      // Fly.io auto-detection prefers authoritative fly-client-ip
      clearProxyEnv();
      process.env.FLY_APP_NAME = "daneon-app";
      expect(getClientIp(reqWithSpoofedXff)).toBe("198.51.100.44");

      // Render & Railway auto-detection use rightmost public XFF hop
      clearProxyEnv();
      process.env.RENDER = "true";
      expect(getClientIp(reqWithSpoofedXff)).toBe("203.0.113.88");

      clearProxyEnv();
      process.env.RAILWAY_ENVIRONMENT = "production";
      expect(getClientIp(reqWithSpoofedXff)).toBe("203.0.113.88");

      // Production warning fires ONCE when unconfigured and req.ip is absent
      clearProxyEnv();
      resetProxyTrustWarningForTest();
      (process.env as Record<string, string | undefined>).NODE_ENV = "production";
      expect(getClientIp(reqWithSpoofedXff)).toBe("127.0.0.1");
      expect(getClientIp(reqWithSpoofedXff)).toBe("127.0.0.1");
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0]?.[0]).toMatch(/TRUST_PROXY_PLATFORM/);
    } finally {
      warnSpy.mockRestore();
      for (const [k, v] of Object.entries(savedEnv)) {
        if (v === undefined) delete (process.env as Record<string, string | undefined>)[k];
        else (process.env as Record<string, string | undefined>)[k] = v;
      }
      resetProxyTrustWarningForTest();
    }
  });
});
