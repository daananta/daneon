import Decimal from "decimal.js";
import { USDC_MINT } from "@/lib/solana-assets";
import { DemoInventory, LedgerError, requireQuantity } from "./inventory";
import {
  DEMO_KAMINO_COLLATERAL_PREFIX as COLLATERAL,
  DEMO_KAMINO_DEBT_PREFIX as DEBT,
  DEMO_KAMINO_SUPPLY_PREFIX as SUPPLY,
  demoUnderlyingMint,
} from "./positions";
import type { DemoOrder } from "./settle";

function loanPrefix(runId: string, stepId: string) {
  return encodeURIComponent(runId) + ":" + encodeURIComponent(stepId) + ":";
}

function repay(book: DemoInventory, { step, run, amountUsd }: DemoOrder) {
  const { positions } = book.wallet;
  const loans = Object.keys(positions).filter(k => k.startsWith(DEBT) && k.endsWith(":" + USDC_MINT));
  let key: string | undefined;

  if (step.repayTargetStepId) {
    if (run) {
      const expected = DEBT + loanPrefix(run.id, step.repayTargetStepId) + USDC_MINT;
      const target = run.steps.find(s => s.stepId === step.repayTargetStepId && s.state === "executed");
      if (target?.demoReceipt?.debtKey === expected && loans.includes(expected)) {
        key = expected;
      }
    }
  } else if (run) {
    const ids = [step.dependsOnStepId, ...(step.dependsOnStepIds ?? [])].filter((id): id is string => Boolean(id));
    const matches = loans.filter(k => ids.some(id => {
      const expected = DEBT + loanPrefix(run.id, id) + USDC_MINT;
      return k === expected && run.steps.some(s => s.stepId === id && s.state === "executed" && s.demoReceipt?.debtKey === expected);
    }));
    // Persisted run steps may omit actionKind. A pending Kamino dependency
    // without that field cannot safely be ruled out as the targeted borrow.
    const targetsLoan = run.steps.some(s => {
      if (!ids.includes(s.stepId)) return false;
      const kind = "actionKind" in s ? s.actionKind : undefined;
      return Boolean(s.demoReceipt?.debtKey) || kind === "kamino-borrow" || kind === "kamino-collateral" ||
        (kind == null && s.protocol === "kamino" && s.state !== "executed");
    });
    if (matches.length === 1) {
      key = matches[0];
    } else if (!matches.length && !targetsLoan) {
      const runPrefix = DEBT + encodeURIComponent(run.id) + ":";
      const runLoans = loans.filter(k => k.startsWith(runPrefix) &&
        run.steps.some(s => s.state === "executed" && s.demoReceipt?.debtKey === k));
      if (runLoans.length === 1) key = runLoans[0];
    }
  } else {
    const hasDeps = Boolean(step.dependsOnStepId || step.dependsOnStepIds?.length);
    if (!hasDeps && loans.length === 1) key = loans[0];
  }

  if (!key) throw new LedgerError("Chưa xác định được một khoản nợ USDC cần trả.", "A single matching USDC loan is required.");
  const prefix = key.slice(DEBT.length, -USDC_MINT.length);
  const collateral = Object.keys(positions).filter(k => k.startsWith(COLLATERAL) &&
    k.slice(COLLATERAL.length, -demoUnderlyingMint(k).length) === prefix);
  if (collateral.length !== 1) throw new LedgerError("Không xác định được tài sản thế chấp của khoản vay.", "Cannot identify collateral for this loan.");

  const principal = positions[key].amount;
  if (amountUsd < 1 && amountUsd !== principal) {
    throw new LedgerError("Chỉ tất toán phần nợ dưới 1 USDC.", "Sub-dollar repayments must close the loan.");
  }
  requireQuantity(principal, 6);
  requireQuantity(amountUsd, 6);
  book.changeDebt(key, -amountUsd);
  const locked = positions[collateral[0]];
  // Principal-only Demo model. Round partial releases down, release the final
  // atom only when the principal reaches zero. No interest or rewards accrued.
  requireQuantity(locked.amount, locked.decimals);
  const atoms = (value: number, decimals: number) => BigInt(new Decimal(value).times(10 ** decimals).toFixed(0));
  const released = atoms(locked.amount, locked.decimals) * atoms(amountUsd, 6) / atoms(principal, 6);
  const quantity = new Decimal(released.toString()).div(10 ** locked.decimals).toNumber();
  if (atoms(quantity, locked.decimals) !== released) {
    throw new LedgerError("Mất độ chính xác khi giải chấp.", "Collateral release would lose precision.");
  }
  if (quantity > 0) book.transfer({
    account: "collateral", key: locked.mint, mint: demoUnderlyingMint(locked.mint), quantity, release: true,
  });
}

export function settleLending(book: DemoInventory, order: DemoOrder) {
  const { step, sim, amountUsd, tokenQty, runId } = order;
  const mint = step.inputMint;
  const input = sim.inAmountUi;
  const output = sim.outAmountUi;
  const mismatch = new LedgerError("Số lượng hoặc mint Kamino khác lệnh đã chọn.", "Kamino amount or mint differs from the order.");
  if ((step.actionKind !== "lp-withdraw" && !mint) || typeof input !== "number" || input <= 0 || !Number.isFinite(input) ||
      (tokenQty !== undefined && input !== tokenQty)) throw mismatch;
  switch (step.actionKind) {
    case "kamino-supply":
    case "lp-withdraw": {
      const release = step.actionKind === "lp-withdraw";
      const underlying = release ? step.outputMint : mint;
      if (!underlying || input !== output || (release ? sim.outputMint : sim.inputMint) !== underlying ||
          (underlying === USDC_MINT && input !== (tokenQty ?? amountUsd))) throw mismatch;
      book.transfer({ account: "supply", key: SUPPLY + underlying, mint: underlying, quantity: input, release });
      return;
    }
    case "kamino-repay":
      if (mint !== USDC_MINT || sim.inputMint !== USDC_MINT || input !== (tokenQty ?? amountUsd) || output !== input) throw mismatch;
      repay(book, order);
      return;
    case "kamino-borrow":
    case "kamino-collateral": {
      if (mint === USDC_MINT || sim.inputMint !== mint || step.outputMint !== USDC_MINT ||
          sim.outputMint !== USDC_MINT || output !== amountUsd) throw mismatch;
      requireQuantity(output, 6);
      const prefix = loanPrefix(runId, step.id);
      const key = DEBT + prefix + USDC_MINT;
      if (book.wallet.positions[key]) throw new LedgerError("Khoản vay đã được ghi sổ.", "Loan already recorded.");
      book.transfer({ account: "collateral", key: COLLATERAL + prefix + mint, mint, quantity: input });
      book.changeDebt(key, output);
      return key;
    }
    default:
      throw new LedgerError("Chưa hỗ trợ thao tác Kamino này.", "Unsupported Kamino action.");
  }
}
