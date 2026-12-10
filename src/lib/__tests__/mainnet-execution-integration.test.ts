import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { POST as jupiterSwapPOST } from "@/app/api/jupiter-swap/route";
import { POST as protocolTxPOST } from "@/app/api/protocol-tx/route";
import { GET as solanaConfirmGET } from "@/app/api/solana-confirm/route";
import { POST as solanaSendPOST } from "@/app/api/solana-send/route";
import { POST as whiteboardPlanPOST } from "@/app/api/whiteboard-plan/route";
import { parseAndNormalizeGenUiAppSpec } from "@/lib/genui-engine";
import { buildComposableDeFiChainSpec } from "@/lib/genui/composable-chain";
import {
  createEmptySpecHistory,
  GENUI_SPEC_HISTORY_LIMIT,
  pushSpecHistorySnapshot,
  redoSpecHistory,
  tryApplyLocalGenUiPatch,
  undoSpecHistory,
} from "@/lib/genui/element-patch";
import { classifyPromptIntent } from "@/lib/genui/intent";
import { localizeGenUiSpec } from "@/lib/genui/localize-spec";
import {
  buildClmmLpVsHodlSpec,
  buildUnleveragedMultiBranchFallbackSpec,
} from "@/lib/genui/presets";
import {
  mergeStructuredIntentIntoContext,
  StructuredIntentSchema,
} from "@/lib/genui/structured-intent";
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
  MSOL_MINT,
  ProtocolTxRequestSchema,
  simulateVersionedTxBase64,
} from "@/lib/protocol-tx";
import { resetRateLimitStore } from "@/lib/rate-limit";
import { SOL_MINT, USDC_MINT } from "@/lib/solana-onchain";

const VALID_USER_PUBKEY = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const RANDOM_TOKEN_MINT = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";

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
          expectedOutAmountRaw: "1000000000",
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

  it("runs exact-TX simulateTransaction inside /api/jupiter-swap and blocks on revert (422), succeeding (200) with real JUP6 CPI", async () => {
    resetRateLimitStore();
    const validTxB64 = makeValidEmptyV0TxBase64();
    let simulateShouldFail = true;

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/swap/v1/quote")) {
          return new Response(
            JSON.stringify({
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
              lastValidBlockHeight: 480_200_000,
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
          expectedOutAmountRaw: "1600000000",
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
          expectedOutAmountRaw: "1600000000",
        }),
      });
      const okRes = await jupiterSwapPOST(okReq);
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
      const res = await protocolTxPOST(req);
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
    const baseSpec = buildClmmLpVsHodlSpec({
      pool: null,
      capitalUsd: 5_000,
      rangePct: 15,
      horizonDays: 30,
      isVi: true,
    });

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

  it("validates StructuredIntentSchema and merges LLM JSON intent into PromptIntentContext safely", () => {
    const sample = StructuredIntentSchema.parse({
      strategyKind: "defensive_loss_budget",
      confidence: 0.92,
      capitalUsd: 12_000,
      horizonDays: 14,
      maxLossUsd: 1_800,
      stressShockPct: -45,
      protocols: ["orca", "kamino"],
      wantsExecutionSteps: true,
    });
    const baseCtx = classifyPromptIntent("Help me protect my SOL stack safely");
    const merged = mergeStructuredIntentIntoContext(baseCtx, sample);
    expect(merged.primaryIntent).toBe("multi-pool-loss-budget");
    expect(merged.params.horizonDays).toBe(14);
    expect(merged.params.capital.maxLossUsd).toBe(1_800);
    expect(merged.params.pointShockPct).toBe(-45);
    expect(merged.flags.hasMultiStepExecution).toBe(true);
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

    // 2) Marinade/mSOL prompt in composable chain MUST NOT emit protocol: "jito" (uses Jupiter swap SOL -> mSOL)
    const msolPrompt =
      "Stake 100 SOL via Marinade for mSOL at 7% APY, collateralize mSOL on Kamino to borrow USDC at 40% LTV (8% borrow APR), swap 50% via Jupiter and LP on Orca ±15% for 30 days.";
    const msolBuilt = buildComposableDeFiChainSpec({
      intentCtx: classifyPromptIntent(msolPrompt, undefined, {
        locale: "en",
        priceBySymbol: { SOL: 150 },
      }),
      pool: null,
      isVi: false,
    });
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

    // 3) Marinade/mSOL prompt in unleveraged multi-branch preset MUST NOT emit protocol: "jito"
    const mbMsol = buildUnleveragedMultiBranchFallbackSpec({
      prompt:
        "Split $10,000: 50% stake SOL via Marinade for mSOL at 7% APY and 50% LP SOL/USDC on Orca ±15% for 30 days.",
      pool: null,
      isVi: false,
    });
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

    // 4) Marginfi / Drift borrow prompt MUST NOT emit protocol: "kamino" (uses advisory protocol: "reserve")
    const marginfiPrompt =
      "I have 100 SOL: collateralize SOL on Marginfi to borrow USDC at 40% LTV (8% borrow APR), swap 50% via Jupiter and LP on Orca ±15% for 30 days.";
    const marginfiBuilt = buildComposableDeFiChainSpec({
      intentCtx: classifyPromptIntent(marginfiPrompt, undefined, {
        locale: "en",
        priceBySymbol: { SOL: 150 },
      }),
      pool: null,
      isVi: false,
    });
    const marginfiBorrowStep = marginfiBuilt.spec.executionSteps?.find(
      (s) => s.id === "step_borrow"
    );
    expect(marginfiBorrowStep).toBeDefined();
    expect(marginfiBorrowStep?.protocol).toBe("reserve");
    expect(marginfiBorrowStep?.subtitle).toContain("https://app.marginfi.com");
    expect(
      marginfiBuilt.spec.executionSteps?.some((s) => s.protocol === "kamino")
    ).toBe(false);

    const driftPrompt =
      "I have 100 SOL: collateralize SOL on Drift to borrow USDC at 40% LTV (8% borrow APR), swap 50% via Jupiter and LP on Orca ±15% for 30 days.";
    const driftBuilt = buildComposableDeFiChainSpec({
      intentCtx: classifyPromptIntent(driftPrompt, undefined, {
        locale: "en",
        priceBySymbol: { SOL: 150 },
      }),
      pool: null,
      isVi: false,
    });
    const driftBorrowStep = driftBuilt.spec.executionSteps?.find(
      (s) => s.id === "step_borrow"
    );
    expect(driftBorrowStep?.protocol).toBe("reserve");
    expect(driftBorrowStep?.subtitle).toContain("https://app.drift.trade");
    expect(
      driftBuilt.spec.executionSteps?.some((s) => s.protocol === "kamino")
    ).toBe(false);

    // 5) LOW-4: Split-principal mode sets dependsOnStepId on step_lp to the active rebalance swap step
    const splitPrompt =
      "I have 100 SOL: stake 60% on Jito to collateralize on Kamino and borrow USDC at 40% LTV, and put the remaining 40% SOL + borrowed USDC into Raydium LP ±15% for 30 days.";
    const splitBuilt = buildComposableDeFiChainSpec({
      intentCtx: classifyPromptIntent(splitPrompt, undefined, {
        locale: "en",
        priceBySymbol: { SOL: 150 },
      }),
      pool: null,
      isVi: false,
    });
    const splitLpStep = splitBuilt.spec.executionSteps?.find(
      (s) => s.id === "step_lp"
    );
    expect(splitLpStep).toBeDefined();
    expect(["step_rebalance_sell", "step_rebalance_buy", "step_borrow"]).toContain(
      splitLpStep?.dependsOnStepId
    );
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
      const res = await solanaSendPOST(req);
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
