import type { GatheredEvidence } from "../../genui/types";
import { USDC_MINT } from "../../solana-assets";
import type { SolanaPool } from "../../types";

/** Only the SOL/USDC fields used by the plan are populated. This never contacts RPC. */
export function solAuditFixture(pool: SolanaPool, usdc: number, now = Date.now()) {
  const fetchedAt = new Date(now).toISOString();
  const inputMint = USDC_MINT, outputMint = pool.baseMint;
  const onChain = { ok: true, mint: outputMint, decimals: 9, isInitialized: true, fetchedAt, extensions: {}, tokenProgram: "spl-token" };
  const out = Math.floor(usdc * 1e9 / pool.priceUsd);
  const quote = { inputMint, outputMint, inputDecimals: 6, outputDecimals: 9, observedAt: now,
    network: "solana", source: "jupiter-live", inAmount: String(usdc * 1e6), outAmount: String(out),
    otherAmountThreshold: String(Math.floor(out * 0.995)), slippageBps: 50,
    jupiterPriceImpactPct: 0.2, priceImpactPct: 0.2,
    routePlan: [{ inputMint, outputMint, percent: 100, ammKey: pool.address, dexLabel: "Orca" }] };
  const evidence = { pools: [pool], primaryPool: pool, volatility: null,
    risk: { mint: outputMint, poolAddress: pool.address, coingecko: { mint: outputMint, poolAddress: pool.address }, onChain },
    jupiter: { quote, fetchedAt, comparisonCurve: [], recommendedSplits: 1 } } as unknown as GatheredEvidence;
  return { evidence, quote, onChain };
}
