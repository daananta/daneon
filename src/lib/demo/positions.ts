import type { PaperPosition } from "@/lib/paper-wallet";
import { USDC_MINT } from "@/lib/solana-assets";

export const DEMO_DEFI_MINT_PREFIX = "defi:";
export const DEMO_KAMINO_COLLATERAL_PREFIX = "defi:kamino-collateral:";
export const DEMO_KAMINO_SUPPLY_PREFIX = "defi:kamino-supply:";
export const DEMO_KAMINO_DEBT_PREFIX = "defi:kamino-debt:";
export const DEMO_LP_PREFIX = "defi:lp:";

/** Inventory keys end in the actual asset mint, including each leg of a new LP. */
export function demoUnderlyingMint(key: string) {
  if (key.startsWith(DEMO_KAMINO_SUPPLY_PREFIX) || key.startsWith(DEMO_KAMINO_COLLATERAL_PREFIX) ||
      (key.startsWith(DEMO_LP_PREFIX) && key.includes(":inventory:"))) {
    return key.slice(key.lastIndexOf(":") + 1);
  }
  return key;
}

/** Resolve spendable and locked inventory to the same price feed. */
export function demoPriceSources(positions: Record<string, PaperPosition>) {
  const sources = new Map<string, { mint: string; poolAddress: string }>();
  for (const pos of Object.values(positions)) {
    const mint = demoUnderlyingMint(pos.mint);
    if (!mint || mint === USDC_MINT || mint.startsWith(DEMO_DEFI_MINT_PREFIX)) continue;
    if (!sources.has(mint) || pos.mint === mint) sources.set(mint, { mint, poolAddress: pos.poolAddress });
  }
  return Array.from(sources.values());
}
