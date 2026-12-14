import type { ExpectedDeltaTone } from "@/lib/execution-step-delta";

export type DemoAccount = "wallet" | "supply" | "collateral" | "debt" | "lp";

export interface DemoChange {
  account: DemoAccount;
  mint: string;
  symbol: string;
  /** Positive debt is an increase in the liability, never spendable cash. */
  quantity: number;
}

export interface DemoReceipt {
  changes: DemoChange[];
  model?: "lp-inventory" | "principal-only";
  lpScale?: number;
  /** Key of the matching outstanding liability, scoped to one originating run and step. */
  debtKey?: string;
  borrowedSpent?: number;
  borrowedFrom?: string;
  consumed?: { stepId: string; mint: string; quantity: number }[];
}

const labels = {
  wallet: ["", ""],
  supply: ["Gửi", "Supplied"],
  collateral: ["Thế chấp", "Collateral"],
  debt: ["Nợ", "Debt"],
  lp: ["LP", "LP"],
};

export function isDemoReceipt(value: unknown): value is DemoReceipt {
  const receipt = value as Partial<DemoReceipt> | null;
  return Array.isArray(receipt?.changes) && receipt.changes.length >= 2 &&
    (receipt.consumed === undefined || (Array.isArray(receipt.consumed) && receipt.consumed.every(c =>
      c && typeof c.stepId === "string" && !!c.stepId && typeof c.mint === "string" && !!c.mint &&
      Number.isFinite(c.quantity) && c.quantity > 0))) &&
    (receipt.borrowedFrom === undefined ? receipt.borrowedSpent === undefined :
      typeof receipt.borrowedFrom === "string" && !!receipt.borrowedFrom && (receipt.borrowedSpent ?? 0) > 0) &&
    receipt.changes.every((c) => c && Object.hasOwn(labels, c.account) &&
      typeof c.mint === "string" && typeof c.symbol === "string" &&
      Number.isFinite(c.quantity) && c.quantity !== 0) &&
    (receipt.lpScale === undefined || (Number.isFinite(receipt.lpScale) && receipt.lpScale > 0 && receipt.lpScale <= 1)) &&
    (receipt.debtKey === undefined || typeof receipt.debtKey === "string") &&
    (receipt.borrowedSpent === undefined ||
      (Number.isFinite(receipt.borrowedSpent) && receipt.borrowedSpent >= 0));
}

const format = new Intl.NumberFormat("en-US", { maximumFractionDigits: 18 });

export function demoReceiptChips(receipt: DemoReceipt, isVi: boolean) {
  return receipt.changes.map(({ account, symbol, quantity }) => {
    const label = labels[account][isVi ? 0 : 1];
    const sign = quantity < 0 ? "−" : "+";
    const tone: ExpectedDeltaTone = account === "debt" ? "debt" :
      account !== "wallet" ? "neutral" : quantity > 0 ? "in" : "out";
    return { text: [label, sign + format.format(Math.abs(quantity)), symbol].filter(Boolean).join(" "), tone };
  });
}

export function describeDemoReceipt(receipt: DemoReceipt, isVi: boolean) {
  return demoReceiptChips(receipt, isVi).map(({ text }) => text).join(" · ");
}
