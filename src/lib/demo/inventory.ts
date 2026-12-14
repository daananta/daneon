import Decimal from "decimal.js";
import { type PaperPosition, type PaperWalletState } from "@/lib/paper-wallet";
import { USDC_MINT } from "@/lib/solana-assets";
import type { DemoAccount, DemoChange } from "./receipt";

export class LedgerError extends Error {
  constructor(readonly vi: string, readonly en: string) {
    super(en);
  }
}

export function requireQuantity(value: number | null | undefined, decimals: number): asserts value is number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 ||
      !Number.isInteger(decimals) || decimals < 0 || decimals > 18 ||
      new Decimal(value).decimalPlaces() > decimals ||
      new Decimal(value).times(10 ** decimals).gt(Number.MAX_SAFE_INTEGER)) {
    throw new LedgerError("Số lượng không hợp lệ ở độ chính xác của token.", "Amount cannot be represented in native token units.");
  }
}

function exact(value: Decimal, decimals: number) {
  if (value.isZero()) return 0;
  const n = value.toNumber();
  requireQuantity(n, decimals);
  if (!value.eq(n)) throw new LedgerError("Mất độ chính xác khi ghi số dư.", "Balance would lose precision.");
  return n;
}

type LockedAccount = Exclude<DemoAccount, "wallet" | "debt">;
interface Transfer {
  account: LockedAccount;
  key: string;
  mint: string;
  quantity: number;
  poolAddress?: string;
  release?: boolean;
}

/** A transaction-local draft. All positions are replaced, never modified in place.
 * Discarding the draft rolls back both legs, including any allocated cost basis. */
export class DemoInventory {
  readonly changes: DemoChange[] = [];
  readonly wallet: PaperWalletState;

  constructor(wallet: PaperWalletState, private readonly timestamp: string) {
    this.wallet = { ...wallet, positions: { ...wallet.positions } };
  }

  private cash(delta: number) {
    const next = new Decimal(this.wallet.usdcBalance).plus(delta);
    if (next.lt(0)) throw new LedgerError("Ví Demo thiếu USDC.", "Insufficient Demo USDC.");
    this.wallet.usdcBalance = exact(next, 6);
    this.changes.push({ account: "wallet", symbol: "USDC", mint: USDC_MINT, quantity: delta });
  }

  changeDebt(key: string, delta: number) {
    requireQuantity(Math.abs(delta), 6);
    const debt = this.wallet.positions[key];
    const next = new Decimal(debt?.amount ?? 0).plus(delta);
    if (next.lt(0)) throw new LedgerError("Khoản trả vượt dư nợ Demo.", "Repayment exceeds outstanding Demo principal.");
    const amount = exact(next, 6);
    this.cash(delta);
    if (amount === 0) delete this.wallet.positions[key];
    else this.wallet.positions[key] = {
      mint: key, symbol: "USDC Debt", poolAddress: "", decimals: 6, amount,
      avgEntryPriceUsd: -1, costBasisUsd: -amount, lastPriceUsd: -1, updatedAt: this.timestamp,
    };
    this.changes.push({ account: "debt", symbol: "USDC", mint: USDC_MINT, quantity: delta });
  }

  transfer({ account, key, mint, quantity, poolAddress, release = false }: Transfer) {
    const { positions } = this.wallet;
    const cash = mint === USDC_MINT;
    const sourceKey = release ? key : mint;
    const targetKey = release ? mint : key;
    const from = positions[sourceKey];
    const to = positions[targetKey];
    if ((!cash || release) && (!from || from.mint !== sourceKey || from.amount < quantity)) {
      throw new LedgerError("Không đủ token đúng mint trong tài khoản nguồn.", "Insufficient balance for the exact source mint.");
    }
    const decimals = cash ? 6 : from.decimals;
    requireQuantity(quantity, decimals);
    if (to && (to.decimals !== decimals || to.mint !== targetKey)) {
      throw new LedgerError("Sai đơn vị token đích.", "Destination token precision mismatch.");
    }

    const symbol = cash ? "USDC" : from.symbol;
    let basis = new Decimal(quantity);
    if (cash && !release) this.cash(-quantity);
    else {
      basis = new Decimal(from.costBasisUsd);
      const left = exact(new Decimal(from.amount).minus(quantity), decimals);
      if (left === 0) delete positions[sourceKey];
      else {
        basis = basis.times(quantity).div(from.amount).toDecimalPlaces(6);
        const cost = exact(new Decimal(from.costBasisUsd).minus(basis), 6);
        positions[sourceKey] = { ...from, amount: left, costBasisUsd: cost, avgEntryPriceUsd: cost / left, updatedAt: this.timestamp };
      }
    }

    if (cash && release) this.cash(quantity);
    else {
      const amount = exact(new Decimal(to?.amount ?? 0).plus(quantity), decimals);
      const cost = exact(new Decimal(to?.costBasisUsd ?? 0).plus(basis), 6);
      const next: PaperPosition = {
        ...to, mint: targetKey, symbol, decimals, amount, costBasisUsd: cost,
        avgEntryPriceUsd: cost / amount, lastPriceUsd: cash ? 1 : from.lastPriceUsd,
        poolAddress: to?.poolAddress ?? (release && account === "lp" ? "" : poolAddress ?? from?.poolAddress ?? ""),
        updatedAt: this.timestamp,
      };
      positions[targetKey] = next;
    }

    const delta = release ? quantity : -quantity;
    if (!cash) this.changes.push({ account: "wallet", mint, symbol, quantity: delta });
    this.changes.push({ account, mint, symbol, quantity: -delta });
  }
}
