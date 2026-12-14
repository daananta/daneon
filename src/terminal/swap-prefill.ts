import Decimal from "decimal.js";
import { fresh } from "@/lib/market-risk/policy";
import { detectTokenImpersonation, USDC_MINT } from "@/lib/solana-assets";
import type { SolanaPool } from "@/lib/types";

export interface SwapPrefill {
  poolAddress: string;
  outputMint: string;
  amountUsdc: number;
  createdAt: number;
}

export type ApplyUsdcBuy = (amountUsd: number, poolAddress?: string, outputMint?: string) => void;

/** Only a buy paid in USDC can be expressed by Terminal's USDC buy ticket. */
export function prepareUsdcBuy(pool: SolanaPool, poolAddress: string, outputMint: string,
  amountUsd: number, now = Date.now()): SwapPrefill | null {
  if (!poolAddress || !outputMint || outputMint === USDC_MINT || pool.address !== poolAddress ||
      pool.baseMint !== outputMint || pool.suspiciousFlags?.length || !pool.observation ||
      !fresh(pool.observation.observedAt, now) || !Number.isFinite(amountUsd) || amountUsd < 1 || amountUsd > 1_000_000) return null;
  // A non-USDC quote (e.g. SOL) is not a USD price for the ticket's USDC.
  const price = pool.quoteMint === USDC_MINT ? pool.quotePriceUsd ?? 1 : 1;
  if (!Number.isFinite(price) || new Decimal(price).minus(1).abs().gt("0.005")) return null;
  const amountUsdc = new Decimal(amountUsd).div(price).toDecimalPlaces(6, Decimal.ROUND_DOWN);
  if (amountUsdc.lt(1) || amountUsdc.gt(1_000_000)) return null;
  const identity = detectTokenImpersonation(pool.baseSymbol, outputMint);
  if (identity.isFakeCanonical || identity.isHomograph) return null;
  return { poolAddress, outputMint, amountUsdc: amountUsdc.toNumber(), createdAt: now };
}

export function matchesPrefill(value: SwapPrefill, address: string, mint: string, now = Date.now()) {
  return value.poolAddress === address && value.outputMint === mint && fresh(value.createdAt, now, 30_000) &&
    value.amountUsdc >= 1 && value.amountUsdc <= 1_000_000;
}
