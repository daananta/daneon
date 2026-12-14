import type { LiveTradeRecord } from "@/store/workbenchStore";
import type { SolanaConfirmResponse } from "@/app/api/solana-confirm/route";
import { positiveAtoms, type SwapIntent } from "./swap-intent";
import { SOL_MINT, USDC_MINT } from "./solana-assets";

export function isAwaitingStatus(trade: LiveTradeRecord) {
  return trade.confirmationStatus === "submitted" || trade.confirmationStatus === "processed";
}

export function unresolvedSwap(trades: LiveTradeRecord[], wallet: string | null, intent: SwapIntent) {
  const match = (t: LiveTradeRecord) => wallet && t.walletAddress === wallet &&
    t.inputMint === intent.inputMint && t.outputMint === intent.outputMint && t.amountRaw === intent.amountRaw;
  return trades.find(t => match(t) && isAwaitingStatus(t)) ??
    trades.find(t => match(t) && t.confirmationStatus === "expired");
}

// Missing receipts and finality are separate from a pending submission.
// Bound the extra reads after confirmation, even if the RPC has no history.
export function needsReconciliation(trade: LiveTradeRecord, now: number) {
  if (isAwaitingStatus(trade)) return true;
  const age = now - (trade.statusObservedAt ?? Date.parse(trade.timestamp));
  if (!(age >= 0 && age < 5 * 60_000)) return false;
  return trade.confirmationStatus === "expired" || trade.confirmationStatus === "confirmed" ||
    (trade.confirmationStatus === "finalized" && !trade.receipt && !trade.messageMismatch &&
      !!trade.inputMint && !!trade.outputMint);
}

export function receiptMismatch(t: LiveTradeRecord) {
  return t.messageMismatch === true || (!!t.receipt && (
    (!!t.amountRaw && t.receipt.spentRaw !== t.amountRaw) ||
    (!!t.minimumOutRaw && (!positiveAtoms(t.minimumOutRaw) || !positiveAtoms(t.receipt.receivedRaw) ||
      BigInt(t.receipt.receivedRaw) < BigInt(t.minimumOutRaw)))));
}

export function hasUsdcFill(t: LiveTradeRecord) {
  return !!t.receipt && (t.inputMint === USDC_MINT || t.outputMint === USDC_MINT);
}

export function canUpdateTrade(previous: LiveTradeRecord | undefined, next: LiveTradeRecord) {
  if (!previous) return true;
  if (previous.walletAddress !== next.walletAddress || previous.signature !== next.signature ||
      previous.messageHash !== next.messageHash || previous.inputMint !== next.inputMint ||
      previous.outputMint !== next.outputMint || previous.amountRaw !== next.amountRaw ||
      previous.minimumOutRaw !== next.minimumOutRaw) return false;
  if (isAwaitingStatus(previous)) {
    return previous.confirmationStatus !== next.confirmationStatus && next.confirmationStatus !== "submitted";
  }
  if (previous.confirmationStatus === "failed") return false;
  if (previous.confirmationStatus === "expired") {
    return next.confirmationStatus === "confirmed" || next.confirmationStatus === "finalized" ||
      next.confirmationStatus === "failed";
  }
  if (previous.confirmationStatus === "confirmed" && next.confirmationStatus === "finalized") return true;
  if (previous.confirmationStatus === "finalized" && next.confirmationStatus === "confirmed" &&
      next.mainnetSlot === previous.mainnetSlot && !previous.receipt && !previous.messageMismatch) {
    return !!next.receipt || !!next.messageMismatch;
  }
  return previous.confirmationStatus === next.confirmationStatus && next.mainnetSlot === previous.mainnetSlot &&
    !previous.receipt && !previous.messageMismatch && (!!next.receipt || next.messageMismatch === true);
}

// Foreground and background reads may complete out of order. A later finality
// update must retain the earlier receipt for the same signature and slot.
export function mergeTrade(previous: LiveTradeRecord | undefined, next: LiveTradeRecord) {
  if (!canUpdateTrade(previous, next)) return null;
  if (previous && previous.mainnetSlot === next.mainnetSlot) {
    const confirmationStatus = previous.confirmationStatus === "finalized" ? "finalized" : next.confirmationStatus;
    if (previous.messageMismatch || (previous.receipt && !next.messageMismatch)) {
      return { ...previous, confirmationStatus };
    }
    if (confirmationStatus !== next.confirmationStatus) return { ...next, confirmationStatus };
  }
  return next;
}

export async function readSwapStatus(trade: LiveTradeRecord, signal?: AbortSignal) {
  const query = new URLSearchParams({ signature: trade.signature, wallet: trade.walletAddress });
  if (trade.inputMint && trade.outputMint) {
    query.set("inputMint", trade.inputMint);
    query.set("outputMint", trade.outputMint);
  }
  if (trade.messageHash) query.set("messageHash", trade.messageHash);
  if (trade.lastValidBlockHeight) query.set("lastValidBlockHeight", String(trade.lastValidBlockHeight));
  const response = await fetch("/api/solana-confirm?" + query, {
    signal: signal ?? AbortSignal.timeout(12_000), cache: "no-store",
  });
  if (!response.ok) throw new Error("Confirmation unavailable");
  const body: SolanaConfirmResponse = await response.json();
  if (body.status === "expired") {
    if (!trade.lastValidBlockHeight || !Number.isSafeInteger(body.currentBlockHeight) || !body.currentBlockHeight ||
        body.currentBlockHeight <= trade.lastValidBlockHeight) return null;
  } else if (body.status === "pending" || !Number.isSafeInteger(body.slot) || Number(body.slot) <= 0 ||
      !["processed", "failed", "confirmed", "finalized"].includes(body.status) ||
      (body.status === "failed" ? body.err == null : body.err !== null)) {
    return null;
  }
  const messageMismatch = body.messageMismatch === true;
  const r = messageMismatch ? null : body.receipt;
  const receipt = (body.status === "confirmed" || body.status === "finalized") && r &&
    positiveAtoms(r.spentRaw) && positiveAtoms(r.receivedRaw) &&
    [r.inputDecimals, r.outputDecimals].every(d => Number.isInteger(d) && d >= 0 && d <= 18) &&
    (trade.inputMint !== SOL_MINT || r.inputDecimals === 9) &&
    (trade.outputMint !== SOL_MINT || r.outputDecimals === 9) &&
    (trade.inputMint !== USDC_MINT || r.inputDecimals === 6) &&
    (trade.outputMint !== USDC_MINT || r.outputDecimals === 6) ? r : null;
  const inAmountUi = receipt ? Number(receipt.spentRaw) / 10 ** receipt.inputDecimals : trade.inAmountUi;
  const outAmountUi = receipt ? Number(receipt.receivedRaw) / 10 ** receipt.outputDecimals : trade.outAmountUi;
  const updated: LiveTradeRecord = {
    ...trade, receipt, messageMismatch, inAmountUi, outAmountUi, confirmationStatus: body.status,
    statusObservedAt: isAwaitingStatus(trade) || trade.confirmationStatus === "expired"
      ? Date.now() : trade.statusObservedAt,
    mainnetSlot: body.slot, unitsConsumed: receipt?.unitsConsumed ?? null,
    notionalUsd: !receipt ? trade.notionalUsd : trade.inputMint === USDC_MINT ? inAmountUi :
      trade.outputMint === USDC_MINT ? outAmountUi : trade.solUsdAtSubmission ?
        trade.solUsdAtSubmission * (trade.inputMint === SOL_MINT ? inAmountUi : outAmountUi) : trade.notionalUsd,
  };
  return mergeTrade(trade, updated);
}
