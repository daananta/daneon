import Decimal from "decimal.js";
import { USDC_MINT } from "../solana-assets";
import type { PaperWalletState } from "../paper-wallet";
import { DEMO_KAMINO_COLLATERAL_PREFIX, DEMO_KAMINO_DEBT_PREFIX, DEMO_KAMINO_SUPPLY_PREFIX, DEMO_LP_PREFIX,
  demoUnderlyingMint } from "./positions";
import { isDemoReceipt, type DemoAccount, type DemoReceipt } from "./receipt";

/** Check the actual wallet delta against each recorded custody account, before publishing either. */
export function reconcilesReceipt(before: PaperWalletState, after: PaperWalletState, receipt: DemoReceipt) {
  if (!isDemoReceipt(receipt)) return false;
  const deltas = new Map<string, Decimal>();
  function add(account: DemoAccount, mint: string, quantity: number) {
    const key = account + "/" + mint;
    deltas.set(key, (deltas.get(key) ?? new Decimal(0)).plus(quantity));
  }
  for (const [state, sign] of [[before, -1], [after, 1]] as const) {
    add("wallet", USDC_MINT, sign * state.usdcBalance);
    for (const [key, pos] of Object.entries(state.positions)) {
      if (key !== pos.mint || !Number.isFinite(pos.amount) || pos.amount <= 0) return false;
      const account = key.startsWith(DEMO_KAMINO_DEBT_PREFIX) ? "debt"
        : key.startsWith(DEMO_KAMINO_COLLATERAL_PREFIX) ? "collateral"
        : key.startsWith(DEMO_KAMINO_SUPPLY_PREFIX) ? "supply"
        : key.startsWith(DEMO_LP_PREFIX) ? "lp" : "wallet";
      add(account, account === "debt" ? USDC_MINT : demoUnderlyingMint(key), sign * pos.amount);
    }
  }
  for (const change of receipt.changes) add(change.account, change.mint, -change.quantity);
  return [...deltas.values()].every(n => n.isZero());
}

export function hasDemoWriteLock() {
  try {
    return typeof navigator !== "undefined" && typeof navigator.locks?.request === "function";
  } catch {
    return false;
  }
}

/** Every writer of the combined wallet + runs record must share this origin lock.
 * localStorage alone cannot provide atomic compare-and-set between tabs. */
export async function serializeDemoWrite(commit: () => boolean): Promise<boolean> {
  if (!hasDemoWriteLock()) return false;
  try {
    return await navigator.locks.request("daneon.demo.wallet", { mode: "exclusive" }, commit);
  } catch {
    return false;
  }
}
