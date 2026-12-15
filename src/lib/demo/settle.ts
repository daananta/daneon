import Decimal from "decimal.js";
import type { ExecutionStepSpec } from "@/lib/execution-flow";
import { PUBLIC_DRY_RUN_SIGNER } from "@/lib/jupiter-simulate";
import {
  executePaperAssetSwap, executePaperBuy, executePaperSell, MAX_TRADE_HISTORY,
  type PaperTradeRecord, type PaperWalletState,
} from "@/lib/paper-wallet";
import {
  JITOSOL_MINT, PROTOCOL_PROGRAM_IDS, verifiedDemoSwap, type ProtocolSimulateResponse,
} from "@/lib/protocol-simulate";
import { SOL_MINT, USDC_MINT } from "@/lib/solana-assets";
import type { StrategyRunRecord } from "@/lib/strategy-runs";
import { DemoInventory, LedgerError, requireQuantity } from "./inventory";
import { settleLending } from "./lending";
import { settleLiquidity } from "./liquidity";
import { reconcilesReceipt } from "./reconcile";
import type { DemoReceipt } from "./receipt";

export interface DemoOrder {
  wallet: PaperWalletState;
  step: ExecutionStepSpec;
  amountUsd: number;
  tokenQty?: number;
  sim: ProtocolSimulateResponse;
  runId: string;
  run: StrategyRunRecord | null;
  timestamp: string;
  spotPool?: string;
  walletExecution?: boolean;
  walletLedgerReadOnly?: boolean;
}

export interface DemoSettlement {
  ok: true;
  before: PaperWalletState;
  wallet: PaperWalletState;
  receipt: DemoReceipt;
  bookedUsd: number;
}

function validate(order: DemoOrder) {
  const { step, sim, amountUsd, run, runId } = order;
  if (order.wallet.readOnly) throw new LedgerError("Bản lưu chỉ đọc.", "Demo snapshot is read-only.");
  const isWalletRebalance = Boolean(order.walletExecution || step.id.startsWith("step_rebal_"));
  if (isWalletRebalance && (order.walletLedgerReadOnly || Object.keys(order.wallet.positions).some(k => k.startsWith("defi:")))) {
    throw new LedgerError(
      "Ví đang có vị thế DeFi khóa hoặc thiếu định giá — không thể tái cân bằng ví.",
      "Wallet has locked DeFi positions or incomplete valuation — rebalance is read-only.",
    );
  }
  if ((step.loopIterations ?? 1) > 1) {
    throw new LedgerError("Khoản vay lặp chỉ dùng để mô phỏng.", "Looped borrowing is a projection only.");
  }
  requireQuantity(amountUsd, 6);
  const effectiveMinAmount = step.inputMint === USDC_MINT && order.tokenQty !== undefined ? Math.max(amountUsd, order.tokenQty) : amountUsd;
  if (effectiveMinAmount < 1 && !(step.protocol === "kamino" && step.actionKind === "kamino-repay")) throw new LedgerError("Mức mô phỏng tối thiểu là $1.", "Simulation requires at least $1.");
  if (run && (new Set(run.steps.map(s => s.stepId)).size !== run.steps.length || run.id !== runId || run.tradingMode !== "demo" || run.status === "closed" ||
      run.steps.some(s => s.stepId === step.id && s.state === "executed"))) {
    throw new LedgerError("Bước đã chạy hoặc phiên không còn hiệu lực.", "Step already executed or run no longer active.");
  }
  if (sim.dryRunResized) {
    throw new LedgerError("Ví mô phỏng chỉ kiểm tra được lệnh nhỏ hơn. Chưa ghi sổ.",
      "The public dry run used a smaller size. No balances changed.");
  }
  const protocol = step.protocol;
  const programs = sim.programIdsInvoked;
  if (protocol === "reserve" || protocol === "solana-audit" ||
      !sim.ok || sim.protocol !== protocol || sim.simulationMode !== "public-dry-run" ||
      sim.simulatedSigner !== PUBLIC_DRY_RUN_SIGNER || sim.verificationScope !== "bpf-tx-simulation" ||
      !Number.isSafeInteger(sim.slot) || Number(sim.slot) <= 0 ||
      !(programs?.includes(PROTOCOL_PROGRAM_IDS[protocol].programId) ||
        (protocol === "jito" && step.actionKind === "unstake" && programs?.includes(PROTOCOL_PROGRAM_IDS.jupiter.programId)))) {
    throw new LedgerError("Thiếu kết quả mô phỏng đúng giao thức.", "Missing matching program simulation evidence.");
  }
}

function fundingParents(step: ExecutionStepSpec) {
  return new Set([step.dependsOnStepId, ...(step.dependsOnStepIds ?? [])].filter(Boolean));
}

function isLoanReceipt(receipt?: DemoReceipt) {
  return Boolean(receipt?.debtKey || receipt?.changes.some(c => c.account === "debt" && c.quantity > 0));
}

function remainingLoanCredit(order: DemoOrder, parents = fundingParents(order.step)) {
  const { step, run } = order;
  const parentLoans = run?.steps.filter(s => s.state === "executed" && parents.has(s.stepId) &&
    isLoanReceipt(s.demoReceipt)) ?? [];
  const explicitBorrow = step.fundingSource === "borrowed";
  const inferredBorrow = step.actionKind !== "kamino-repay" && parentLoans.length > 0;
  if (!explicitBorrow && !inferredBorrow) return;
  const sources = parents.size
    ? parentLoans
    : (run?.steps.filter(s => s.state === "executed" && isLoanReceipt(s.demoReceipt)) ?? []);
  const source = sources.length === 1 ? sources[0] : undefined;
  const debtKey = source?.demoReceipt?.debtKey;
  const outstanding = debtKey && order.wallet.positions[debtKey];
  if (!source || !outstanding) throw new LedgerError("Chưa có khoản vay đang mở tương ứng.", "Missing matching outstanding loan.");
  // A repayment in another run must never free credit or affect a different loan.
  let credit = new Decimal(outstanding.amount);
  for (const record of run?.steps ?? []) {
    const booked = record.demoReceipt;
    if (record.state === "executed" && booked?.borrowedFrom === source.stepId) {
      credit = credit.minus(booked.borrowedSpent ?? 0);
    }
  }
  return { stepId: source.stepId, credit };
}

function applyFunding(order: DemoOrder, receipt: DemoReceipt) {
  const { step, run } = order;
  const parents = fundingParents(step);
  const funded = step.fundingSource === "prior-step" || step.fundingSource === "borrowed" ||
    (parents.size > 0 && (step.fundingSource === "lp-prep" || step.actionKind === "lp-deposit" ||
      (step.protocol === "kamino" && step.inputMint === JITOSOL_MINT)));
  if (funded) {
    const missing = new LedgerError("Chưa có đủ biên nhận đúng tài sản của bước trước.", "Missing or exhausted funding receipt.");
    if (!run || !parents.size) throw missing;
    const inputs = receipt.changes.filter(c => c.account === "wallet" && c.quantity < 0);
    for (const id of parents) {
      const parent = run.steps.find(s => s.stepId === id && s.state === "executed");
      if (!parent || (!parent.demoReceipt && parent.protocol !== "solana-audit" && parent.protocol !== "reserve")) throw missing;
    }
    // A reserve earmarks wallet cash without generating a swap receipt.
    const reserveParent = step.actionKind === "kamino-repay" &&
      run.steps.some(s => parents.has(s.stepId) && s.state === "executed" && s.protocol === "reserve");
    for (const input of inputs) {
      const sources = run.steps.filter(s => parents.has(s.stepId) && s.state === "executed" &&
        s.demoReceipt?.changes.some(c => c.account === "wallet" && c.mint === input.mint && c.quantity > 0));
      // A basket may also use an unencumbered wallet leg. The prep output is mandatory.
      if (!sources.length && (step.actionKind === "lp-deposit" || (reserveParent && input.mint === USDC_MINT))) continue;
      if (sources.length !== 1) throw missing;
      const parent = sources[0];
      let left = new Decimal(parent.demoReceipt!.changes.find(c => c.account === "wallet" &&
        c.mint === input.mint && c.quantity > 0)!.quantity);
      for (const record of run.steps) {
        if (record.state !== "executed") continue;
        for (const spent of record.demoReceipt?.consumed ?? []) {
          if (spent.stepId === parent.stepId && spent.mint === input.mint) left = left.minus(spent.quantity);
        }
      }
      if (left.lt(-input.quantity)) throw missing;
      (receipt.consumed ??= []).push({ stepId: parent.stepId, mint: input.mint, quantity: -input.quantity });
    }
    if (inputs.length && !receipt.consumed?.length && !reserveParent) throw missing;
  }
  const spending = receipt.changes.find(c => c.account === "wallet" && c.mint === USDC_MINT && c.quantity < 0);
  if (!spending) return;
  const loan = remainingLoanCredit(order, parents);
  if (!loan) return;
  if (loan.credit.lt(-spending.quantity)) throw new LedgerError("Không đủ USDC còn lại từ khoản vay.", "Insufficient unspent loan proceeds.");
  receipt.borrowedFrom = loan.stepId;
  receipt.borrowedSpent = -spending.quantity;
}

function settleSwap(order: DemoOrder, evidence: ReturnType<typeof tradeEvidence>): DemoSettlement {
  const { sim, step, wallet, tokenQty, amountUsd, spotPool } = order;
  const { inputMint, outputMint } = step;
  const input = sim.inAmountUi;
  const output = sim.outAmountUi;
  const mismatch = new LedgerError("Cặp token hoặc số lượng mô phỏng khác lệnh.", "Simulated pair or amount differs from the order.");
  if (typeof input !== "number" || typeof output !== "number" || !inputMint || !outputMint ||
      inputMint !== sim.inputMint || outputMint !== sim.outputMint || (tokenQty !== undefined && tokenQty !== input)) throw mismatch;
  const held = wallet.positions[inputMint];
  const existingOut = outputMint === USDC_MINT ? undefined : wallet.positions[outputMint];
  if (input > (inputMint === USDC_MINT ? wallet.usdcBalance : held?.amount ?? 0)) {
    throw new LedgerError("Ví Demo không đủ " + step.inputSymbol + ".", "Insufficient Demo " + step.inputSymbol + ".");
  }
  let fill;
  if (step.protocol === "jito") {
    const unstake = step.actionKind === "unstake";
    if (inputMint !== (unstake ? JITOSOL_MINT : SOL_MINT) || outputMint !== (unstake ? SOL_MINT : JITOSOL_MINT)) throw mismatch;
    if ((held && held.decimals !== 9) || (existingOut && existingOut.decimals !== 9)) {
      throw new LedgerError("Sai đơn vị token đích.", "Destination token precision mismatch.");
    }
    requireQuantity(input, 9);
    requireQuantity(output, 9);
    fill = executePaperAssetSwap(wallet, {
      ...evidence, fromMint: inputMint, fromSymbol: held?.symbol, fromAmount: input,
      toMint: outputMint, toSymbol: unstake ? "SOL" : "jitoSOL", toPoolAddress: spotPool, toDecimals: 9,
      toAmount: output, notionalUsd: amountUsd, side: unstake ? "sell" : "buy",
    });
  } else {
    const sell = step.actionKind === "sell" || outputMint === USDC_MINT;
    const isTokenToToken = inputMint !== USDC_MINT && outputMint !== USDC_MINT;
    const verified = verifiedDemoSwap(sim, { inputMint, outputMint, sell, tokenQty, amountUsd });
    if (!verified || ((sell || isTokenToToken) && held?.decimals !== verified.inputDecimals)) throw mismatch;
    if (existingOut && existingOut.decimals !== verified.outputDecimals) {
      throw new LedgerError("Sai đơn vị token đích.", "Destination token precision mismatch.");
    }
    if (isTokenToToken) {
      requireQuantity(input, verified.inputDecimals);
      requireQuantity(output, verified.outputDecimals);
      fill = executePaperAssetSwap(wallet, {
        ...evidence, fromMint: inputMint, fromSymbol: held?.symbol ?? step.inputSymbol, fromAmount: input,
        toMint: outputMint, toSymbol: step.outputSymbol, toPoolAddress: spotPool, toDecimals: verified.outputDecimals,
        toAmount: output, notionalUsd: amountUsd, side: "buy",
      });
    } else if (sell) {
      fill = executePaperSell(wallet, { ...evidence, mint: inputMint, tokenSold: input, usdcReceived: output });
    } else {
      fill = executePaperBuy(wallet, {
        ...evidence, mint: outputMint, symbol: step.outputSymbol, poolAddress: spotPool, decimals: verified.outputDecimals,
        usdcSpent: input, tokenReceived: output,
      });
    }
  }
  if (!fill.ok) throw new LedgerError(fill.error, fill.error);
  if (fill.trade.inAmountUi !== input || fill.trade.outAmountUi !== output) throw mismatch;
  const receipt: DemoReceipt = { changes: [
    { account: "wallet", mint: inputMint, symbol: fill.trade.inSymbol, quantity: -input },
    { account: "wallet", mint: outputMint, symbol: fill.trade.outSymbol, quantity: output },
  ] };
  applyFunding(order, receipt);
  return { ok: true, before: wallet, wallet: fill.state, receipt, bookedUsd: fill.trade.notionalUsd };
}

function tradeEvidence({ sim, timestamp, runId, step }: DemoOrder) {
  return {
    tradeId: JSON.stringify([runId, step.id]), timestamp, priceImpactPct: sim.priceImpactPct ?? 0,
    routeLabels: sim.routeLabels, mainnetSlot: sim.slot, unitsConsumed: sim.unitsConsumed,
  };
}

/** Preview and execution use the same deterministic transition. Persistence
 * belongs to the caller and is only attempted for a successful settlement. */
export function settleDemoStep(order: DemoOrder): DemoSettlement | { ok: false; vi: string; en: string } {
  const result = transition(order);
  if (result.ok && !reconcilesReceipt(result.before, result.wallet, result.receipt)) {
    return { ok: false, vi: "Chênh lệch số dư và biên nhận.", en: "Receipt does not reconcile with the wallet." };
  }
  return result;
}

function transition(order: DemoOrder): DemoSettlement | { ok: false; vi: string; en: string } {
  try {
    validate(order);
    const { step, wallet, timestamp, amountUsd } = order;
    const evidence = tradeEvidence(order);
    if (step.protocol === "jupiter" || step.protocol === "jito") return settleSwap(order, evidence);
    const book = new DemoInventory(wallet, timestamp);
    const receipt: DemoReceipt = { changes: book.changes };
    let bookedUsd = amountUsd;
    if (step.protocol === "kamino") {
      const debtKey = settleLending(book, order);
      if (debtKey) receipt.debtKey = debtKey;
      receipt.model = "principal-only";
    } else {
      const loan = step.actionKind === "lp-deposit" ? remainingLoanCredit(order) : undefined;
      const maxUsdcAvailable = loan ? Math.max(0, Math.min(wallet.usdcBalance, loan.credit.toNumber())) : wallet.usdcBalance;
      const deposit = settleLiquidity(book, order, maxUsdcAvailable);
      receipt.lpScale = deposit.scale;
      bookedUsd = deposit.bookedUsd;
      receipt.model = "lp-inventory";
    }
    applyFunding(order, receipt);
    const debit = receipt.changes.find(c => c.account === "wallet" && c.quantity < 0)
      ?? receipt.changes.find(c => c.quantity < 0)
      ?? receipt.changes[0];
    const credit = receipt.changes.find(c => c.quantity > 0);
    const { tradeId, ...details } = evidence;
    const trade: PaperTradeRecord = {
      ...details, id: tradeId, demoReceipt: receipt, side: "transfer",
      mint: debit.mint, symbol: debit.symbol, inSymbol: debit.symbol, outSymbol: credit?.symbol ?? step.outputSymbol,
      inAmountUi: -debit.quantity, outAmountUi: credit ? Math.abs(credit.quantity) : 0,
      notionalUsd: bookedUsd,
      effectivePriceUsd: 0,
    };
    book.wallet.trades = [trade, ...wallet.trades].slice(0, MAX_TRADE_HISTORY);
    return { ok: true, before: wallet, wallet: book.wallet, receipt, bookedUsd };
  } catch (error) {
    if (!(error instanceof LedgerError)) throw error;
    return { ok: false, vi: error.vi, en: error.en };
  }
}
