import Decimal from "decimal.js";
import { USDC_MINT } from "@/lib/solana-assets";
import { PROTOCOL_PROGRAM_IDS } from "@/lib/protocol-simulate";
import { DemoInventory, LedgerError, requireQuantity } from "./inventory";
import { DEMO_LP_PREFIX } from "./positions";
import type { DemoOrder } from "./settle";

/** The simulator supplies a modeled basket, not collectible on-chain LP units.
 * Keep both assets identifiable by venue and pool. Never convert a redemption
 * to cash at a guessed price or report unobserved fees. */
export function settleLiquidity(book: DemoInventory, order: DemoOrder, maxUsdcAvailable?: number) {
  const { step, sim, amountUsd, run } = order;
  if (step.protocol !== "orca" && step.protocol !== "raydium" && step.protocol !== "meteora") {
    throw new LedgerError("Giao thức LP không hỗ trợ.", "Unsupported LP protocol.");
  }
  const program = PROTOCOL_PROGRAM_IDS[step.protocol].programId;
  const account = sim.verifiedAccounts?.find(a => !a.executable && a.owner === program);
  const poolAddress = account?.address;
  const mint = step.inputMint === USDC_MINT ? step.outputMint : step.inputMint;
  if (!mint || mint === USDC_MINT || !poolAddress || (step.poolAddress && step.poolAddress !== poolAddress) ||
      (step.secondaryInputMint && step.secondaryInputMint !== USDC_MINT) ||
      (step.secondaryInputSymbol && step.secondaryInputSymbol.toUpperCase() !== "USDC") ||
      ![sim.inputMint, sim.outputMint].includes(mint) ||
      ![sim.inputMint, sim.outputMint].every(m => m === mint || m === USDC_MINT)) {
    throw new LedgerError("Cần đúng pool và cặp token/USDC đã xác minh.", "A matching verified token/USDC pool is required.");
  }
  const prefix = DEMO_LP_PREFIX + step.protocol + ":inventory:" + poolAddress + ":";
  const base = { account: "lp" as const, key: prefix + mint, poolAddress, mint };
  const quote = { ...base, key: prefix + USDC_MINT, mint: USDC_MINT };
  const { positions } = book.wallet;
  const held = positions[base.key];
  if (step.actionKind === "lp-withdraw") {
    const stable = positions[quote.key];
    if (!held || !stable || held.lpPrincipalUsd !== amountUsd) {
      throw new LedgerError("Demo chỉ trả lại toàn bộ cặp đã ghi nhận tại đúng pool.", "Demo can only return the full recorded basket for this pool.");
    }
    book.transfer({ ...base, release: true, quantity: held.amount });
    book.transfer({ ...quote, release: true, quantity: stable.amount });
    return { scale: 1, bookedUsd: amountUsd };
  }

  const split = sim.lpDepositSplit;
  if (step.actionKind !== "lp-deposit" || !split?.poolVerifiedOnChain ||
      !(split.quoteUsdAmount > 0 && split.quoteUsdAmount < amountUsd) || !positions[mint]) {
    throw new LedgerError("Thiếu số dư token hoặc tỷ lệ nạp LP đã xác minh.", "Missing base tokens or verified LP split.");
  }
  const decimals = positions[mint].decimals;
  requireQuantity(split.baseTokenAmount, decimals);
  requireQuantity(split.quoteUsdAmount, 6);

  // A linked prep swap can settle below the modeled leg. Reduce BOTH legs
  // together and leave the excess in cash/spot. Never dip into an unrelated lot.
  const ids = new Set([step.dependsOnStepId, ...step.dependsOnStepIds ?? []].filter((id): id is string => Boolean(id)));
  const hasExplicitPrep = Boolean(run?.steps.some(s => s.feedsLpStepId === step.id));
  const jupiterParents = run?.steps.filter(s => ids.has(s.stepId) && s.protocol === "jupiter" && s.state === "executed") ?? [];
  const prep = hasExplicitPrep
    ? (() => {
        const tagged = jupiterParents.filter(s => s.feedsLpStepId === step.id);
        return tagged.length === 1 ? tagged[0] : undefined;
      })()
    : jupiterParents.find(s => s.stepId === step.dependsOnStepId) ??
      (jupiterParents.length === 1 ? jupiterParents[0] : undefined);
  const received = prep?.demoReceipt?.changes.find(c => c.account === "wallet" && c.quantity > 0);
  const remainingParentReceipt = (asset: string): Decimal | null => {
    if (!run || !ids.size) return null;
    const sources = run.steps.filter(s => ids.has(s.stepId) && s.state === "executed" &&
      s.demoReceipt?.changes.some(c => c.account === "wallet" && c.mint === asset && c.quantity > 0));
    if (!sources.length) return null;
    if (sources.length !== 1) {
      throw new LedgerError("Chưa có đủ biên nhận đúng tài sản của bước trước.", "Missing or exhausted funding receipt.");
    }
    const parent = sources[0];
    const credit = parent.demoReceipt!.changes.find(c => c.account === "wallet" && c.mint === asset && c.quantity > 0)!;
    let left = new Decimal(credit.quantity);
    for (const record of run.steps) {
      if (record.state !== "executed") continue;
      for (const spent of record.demoReceipt?.consumed ?? []) {
        if (spent.stepId === parent.stepId && spent.mint === asset) left = left.minus(spent.quantity);
      }
    }
    return left;
  };

  let scale = new Decimal(1);
  let baseCap: Decimal | null = null;
  let quoteCap: Decimal | null = null;
  if (received) {
    const needed = received.mint === mint ? split.baseTokenAmount : received.mint === USDC_MINT ? split.quoteUsdAmount : 0;
    if (!needed) throw new LedgerError("Token chuẩn bị sai cặp LP.", "Prep output does not match the LP pair.");
    const baseReceiptLeft = remainingParentReceipt(mint);
    const quoteReceiptLeft = remainingParentReceipt(USDC_MINT);
    const baseHeld = new Decimal(positions[mint].amount);
    const usdcCap = new Decimal(maxUsdcAvailable ?? book.wallet.usdcBalance);
    baseCap = baseReceiptLeft ? Decimal.min(baseHeld, baseReceiptLeft) : baseHeld;
    quoteCap = quoteReceiptLeft ? Decimal.min(usdcCap, quoteReceiptLeft) : usdcCap;
    scale = Decimal.min(
      scale,
      baseCap.div(split.baseTokenAmount),
      quoteCap.div(split.quoteUsdAmount),
    );
  }
  if (scale.lte(0)) {
    throw new LedgerError("Không đủ tài sản để nạp cả hai phần LP.", "Insufficient funds for both LP legs.");
  }
  const quantity = (n: number, places: number) => scale.times(n).toDecimalPlaces(places, Decimal.ROUND_DOWN).toNumber();
  const baseQty = baseCap
    ? Math.min(quantity(split.baseTokenAmount, decimals), baseCap.toDecimalPlaces(decimals, Decimal.ROUND_DOWN).toNumber())
    : quantity(split.baseTokenAmount, decimals);
  const quoteQty = quoteCap
    ? Math.min(quantity(split.quoteUsdAmount, 6), quoteCap.toDecimalPlaces(6, Decimal.ROUND_DOWN).toNumber())
    : quantity(split.quoteUsdAmount, 6);
  const baseSplitUsd = new Decimal(amountUsd).minus(split.quoteUsdAmount);
  const baseBookedUsd = new Decimal(baseQty).eq(split.baseTokenAmount)
    ? baseSplitUsd
    : new Decimal(baseQty).times(baseSplitUsd).div(split.baseTokenAmount);
  const bookedUsd = baseBookedUsd.plus(quoteQty).toDecimalPlaces(6, Decimal.ROUND_DOWN).toNumber();
  if (baseQty <= 0 || quoteQty <= 0 || bookedUsd <= 0) {
    throw new LedgerError("Không đủ tài sản để nạp cả hai phần LP.", "Insufficient funds for both LP legs.");
  }
  requireQuantity(bookedUsd, 6);
  book.transfer({ ...base, quantity: baseQty });
  book.transfer({ ...quote, quantity: quoteQty });
  const total = new Decimal(held?.lpPrincipalUsd ?? 0).plus(bookedUsd).toNumber();
  requireQuantity(total, 6);
  positions[base.key] = { ...positions[base.key], lpPrincipalUsd: total };
  return { scale: scale.toNumber(), bookedUsd };
}
