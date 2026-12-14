import { describe, expect, it, vi } from "vitest";
import type { LiveTradeRecord } from "@/store/workbenchStore";
import {
  canUpdateTrade, isAwaitingStatus, mergeTrade, needsReconciliation, readSwapStatus, receiptMismatch, unresolvedSwap,
} from "../swap-confirmation";
import { PUBLIC_DRY_RUN_SIGNER, verifiedSimulationOutput } from "../jupiter-simulate";
import { SOL_MINT, USDC_MINT } from "../solana-onchain";
import { JUP_MINT } from "./helpers/pbt-strategy-ir-arbs";

const intent = { inputMint: USDC_MINT, outputMint: JUP_MINT, amountRaw: "1000000", slippageBps: 50 };
const trade: LiveTradeRecord = {
  ...intent, id: "order", side: "buy", walletAddress: SOL_MINT, signature: "1".repeat(88),
  mint: JUP_MINT, symbol: "JUP", inAmountUi: 1, inSymbol: "USDC", outAmountUi: 4, outSymbol: "JUP",
  notionalUsd: 1, priceImpactPct: 0.2, routeLabels: [], mainnetSlot: null, unitsConsumed: null,
  confirmationStatus: "submitted", timestamp: "2026-01-01T00:00:00Z", lastValidBlockHeight: 1234,
};

describe("swap lifecycle", () => {
  it("requires full-size evidence for the current signer, slot, program and exact displayed minimum", () => {
    const simulation = {
      simulationMode: "public-dry-run" as const, simulatedSigner: PUBLIC_DRY_RUN_SIGNER,
      simulatedAmountRaw: "100", isDownscaledDryRun: false, targetProgramInvoked: true,
      slot: 1, rpcErr: null, ok: true, outAmount: "9007199254740993",
    };
    const minimum = simulation.outAmount;
    expect(verifiedSimulationOutput(simulation, "100", minimum)).toBe(minimum);
    for (const change of [{ slot: null }, { targetProgramInvoked: false }, { isDownscaledDryRun: true },
        { simulatedAmountRaw: "99" }, { outAmount: "9007199254740992" }, { rpcErr: "invalid" }]) {
      expect(verifiedSimulationOutput({ ...simulation, ...change }, "100", minimum)).toBeNull();
    }
    const shortage = { ...simulation, ok: false, rpcErr: "InsufficientFunds", signerBalanceLimited: true };
    expect(verifiedSimulationOutput(shortage, "100", minimum)).toBe(minimum);
    expect(verifiedSimulationOutput(shortage, "100", minimum, SOL_MINT)).toBeNull();
    const live = { ...simulation, simulationMode: "connected-wallet" as const, simulatedSigner: SOL_MINT };
    expect(verifiedSimulationOutput(live, "100", minimum, SOL_MINT)).toBe(minimum);
    expect(verifiedSimulationOutput(live, "100", minimum, JUP_MINT)).toBeNull();
    expect(verifiedSimulationOutput({ ...live, ok: false, signerBalanceLimited: true }, "100", minimum, SOL_MINT)).toBeNull();
  });

  it("blocks a matching pending trade across reloads even after changing slippage", () => {
    const history = JSON.parse(JSON.stringify([trade]));
    expect(unresolvedSwap(history, SOL_MINT, { ...intent, slippageBps: 100 })).toEqual(trade);
    expect(unresolvedSwap(history, JUP_MINT, intent)).toBeUndefined();
    expect(unresolvedSwap(history, SOL_MINT, { ...intent, amountRaw: "1000001" })).toBeUndefined();
    expect(unresolvedSwap(history, SOL_MINT, { ...intent, outputMint: SOL_MINT })).toBeUndefined();
    const processed = { ...trade, confirmationStatus: "processed" as const };
    const confirmed = { ...trade, confirmationStatus: "confirmed" as const };
    expect(isAwaitingStatus(processed)).toBe(true);
    expect(canUpdateTrade(processed, trade)).toBe(false);
    expect(canUpdateTrade(processed, confirmed)).toBe(true);
    expect(canUpdateTrade(confirmed, processed)).toBe(false);
    expect(canUpdateTrade(confirmed, { ...trade, confirmationStatus: "expired" })).toBe(false);
    expect(unresolvedSwap([confirmed], SOL_MINT, intent)).toBeUndefined();
  });

  it("retains a delayed receipt across a racing finality read, without changing the order identity", () => {
    const confirmed = { ...trade, mainnetSlot: 33, confirmationStatus: "confirmed" as const };
    const receipt = { spentRaw: "1000000", receivedRaw: "3999867", inputDecimals: 6, outputDecimals: 6,
      feeLamports: 5000, unitsConsumed: 123 };
    const matched = { ...confirmed, receipt, outAmountUi: 3.999867 };
    const finalized = { ...confirmed, confirmationStatus: "finalized" as const };
    const filled = mergeTrade(confirmed, matched);
    expect(filled).toEqual(matched);
    expect(mergeTrade(matched, finalized)).toMatchObject({ confirmationStatus: "finalized", receipt, outAmountUi: 3.999867 });
    expect(mergeTrade(finalized, { ...finalized, receipt })?.receipt).toEqual(receipt);
    expect(mergeTrade(finalized, matched)).toMatchObject({ confirmationStatus: "finalized", receipt });
    expect(mergeTrade(matched, confirmed)).toBeNull();
    expect(mergeTrade(matched, { ...finalized, mainnetSlot: 44 })?.receipt).toBeUndefined();
    for (const change of [{ signature: "other" }, { walletAddress: "other" }, { amountRaw: "1" },
      { inputMint: SOL_MINT }, { messageHash: "a".repeat(64) }, { minimumOutRaw: "1" }]) {
      expect(mergeTrade(confirmed, { ...finalized, ...change })).toBeNull();
    }
    expect(receiptMismatch({ ...matched, minimumOutRaw: "3999867" })).toBe(false);
    expect(receiptMismatch({ ...matched, minimumOutRaw: "3999868" })).toBe(true);
    expect(receiptMismatch({ ...matched, amountRaw: "1000001" })).toBe(true);
    expect(receiptMismatch({ ...finalized, messageMismatch: true })).toBe(true);
  });

  it("keeps reading after confirmation and expiry but stops after final receipt or the retry window", () => {
    const now = Date.parse(trade.timestamp) + 3_600_000;
    const finalized = { ...trade, confirmationStatus: "finalized" as const, statusObservedAt: now };
    expect(needsReconciliation(trade, now)).toBe(true);
    expect(needsReconciliation({ ...finalized, confirmationStatus: "confirmed" }, now)).toBe(true);
    expect(needsReconciliation({ ...finalized, confirmationStatus: "expired" }, now)).toBe(true);
    expect(needsReconciliation({ ...finalized, confirmationStatus: "failed" }, now)).toBe(false);
    expect(needsReconciliation(finalized, now + 299_999)).toBe(true);
    expect(needsReconciliation(finalized, now + 300_000)).toBe(false);
    expect(needsReconciliation({ ...finalized, messageMismatch: true }, now)).toBe(false);
    expect(needsReconciliation({ ...finalized, receipt: { spentRaw: "1000000", receivedRaw: "3999867",
      inputDecimals: 6, outputDecimals: 6, feeLamports: 5000, unitsConsumed: 123 } }, now)).toBe(false);
  });

  it("reconciles by signature without re-sending and keeps quotes separate from owner deltas", async () => {
    const mock = vi.spyOn(globalThis, "fetch");
    try {
      const receipt = { spentRaw: "1000000", receivedRaw: "3999867", inputDecimals: 6, outputDecimals: 6, unitsConsumed: 123 };
      mock.mockResolvedValueOnce(Response.json({ status: "confirmed", slot: 123, err: null, receipt }));
      const result = await readSwapStatus(trade);
      expect(result).toMatchObject({ confirmationStatus: "confirmed", outAmountUi: 3.999867, unitsConsumed: 123, mainnetSlot: 123 });
      const url = new URL(String(mock.mock.calls[0][0]), "http://localhost");
      expect(url.pathname).toBe("/api/solana-confirm");
      expect(url.searchParams.get("wallet")).toBe(trade.walletAddress);
      expect(url.searchParams.get("signature")).toBe(trade.signature);
      expect(url.searchParams.get("lastValidBlockHeight")).toBe("1234");
      mock.mockResolvedValueOnce(Response.json({ status: "pending", slot: null }));
      expect(await readSwapStatus(trade)).toBeNull();
      mock.mockResolvedValueOnce(Response.json({ status: "expired", currentBlockHeight: 1234 }));
      expect(await readSwapStatus(trade)).toBeNull();
      mock.mockResolvedValueOnce(Response.json({ status: "expired", currentBlockHeight: 1235, slot: null }));
      expect(await readSwapStatus(trade)).toMatchObject({ confirmationStatus: "expired", receipt: null });
      mock.mockResolvedValueOnce(Response.json({ status: "failed", err: "reverted", slot: 6, receipt }));
      expect(await readSwapStatus(trade)).toMatchObject({ confirmationStatus: "failed", receipt: null });
      mock.mockResolvedValueOnce(new Response(null, { status: 503 }));
      await expect(readSwapStatus(trade)).rejects.toThrow("Confirmation unavailable");
    } finally { mock.mockRestore(); }
  });
});
