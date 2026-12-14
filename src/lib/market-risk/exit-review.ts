import Decimal from "decimal.js";
import type { SwapIntent } from "../swap-intent";
import type { SellExposure } from "./route-exposure";
import { comparisonIsCurrent, withinCostLimit } from "../order-size-comparison";
import type { compareOrderSizes } from "../round-trip-quotes";
import type { SolanaMintOnChainIntel } from "../solana-onchain";
import { fresh } from "./policy";

type Snapshot = Awaited<ReturnType<typeof compareOrderSizes>>;

type MintReading = Pick<SolanaMintOnChainIntel, "ok" | "rpcStatus" | "mint" | "fetchedAt" | "extensions" |
  "isInitialized" | "tokenProgram" | "freezeAuthority" | "mintAuthority" | "slot">;

export function mintReview(mint: string, raw: MintReading | null | undefined, now: number) {
  if (!raw?.ok || raw.rpcStatus !== "ok" || raw.mint !== mint || !fresh(Date.parse(raw.fetchedAt), now) ||
      !raw.extensions || !raw.isInitialized || !["spl-token", "token-2022"].includes(raw.tokenProgram)) return null;
  const ext = raw.extensions;
  const flags: string[] = [];
  if (raw.freezeAuthority) flags.push("Freeze authority");
  if (ext.defaultAccountState?.toLowerCase() === "frozen") flags.push("Default frozen");
  if (ext.pausableConfig?.paused) flags.push("Paused");
  if (ext.transferHook?.programId) flags.push("TransferHook");
  if (ext.permanentDelegate) flags.push("Permanent delegate");
  if (raw.mintAuthority) flags.push("Mint authority");
  if (ext.transferFeeConfig) {
    const bps = ext.transferFeeConfig.transferFeeBasisPoints;
    flags.push(bps == null ? "TransferFee" : "TransferFee " + bps + " bps");
  }
  return { flags, program: raw.tokenProgram, slot: raw.slot, at: Date.parse(raw.fetchedAt) };
}

export function sellLimit(exposure: SellExposure | null | undefined, capBps: number) {
  if (exposure?.peak && exposure.peak.notionalUsd.mul(10000).gt(new Decimal(exposure.peak.tvl).mul(capBps))) {
    return "over";
  }
  return exposure?.complete && exposure.peak ? "fits" : "unknown";
}

/** Apply a cap only to verified pools on the actual reverse route. */
export function exitReview(snapshot: Snapshot | null, now: number, costBps: number | null,
  tvlBps: number | null, exposures: readonly (SellExposure | null)[] | null, usdc: boolean) {
  if (!snapshot || !comparisonIsCurrent(snapshot.startedAt, now) || costBps === null) return null;
  if (tvlBps !== null && (!usdc || !exposures || exposures.length !== snapshot.rows.length ||
      !Number.isInteger(tvlBps) || tvlBps <= 0 || tvlBps > 10000)) return null;
  let best = -1;
  let priced = 0;
  let unknown = 0;
  const eligible = snapshot.rows.map(({ amountRaw, entry, exit }, i) => {
    if (!entry || !exit || entry.inAmount !== amountRaw) return false;
    const fits = withinCostLimit(amountRaw, exit.returnedRaw, costBps);
    if (fits === null) return false;
    priced++;
    if (!fits) return false;
    if (tvlBps !== null) {
      const status = sellLimit(exposures?.[i], tvlBps);
      if (status === "unknown") unknown++;
      if (status !== "fits") return false;
    }
    if (best < 0 || BigInt(amountRaw) > BigInt(snapshot.rows[best].amountRaw)) best = i;
    return true;
  });
  return { best, priced, eligible, unknown };
}

/** A comparison is a reference for the ticket, never an authorization or a price floor. */
export type SizeChoice = {
  intent: SwapIntent;
  returnedRaw: string;
  costBps: number | null;
  capBps: number | null;
};

export function reviewSizeChoice(
  choice: SizeChoice, intent: SwapIntent, returnedRaw: string | null, exposure: SellExposure | null,
) {
  const previous = choice.intent;
  if (intent.inputMint !== previous.inputMint || intent.outputMint !== previous.outputMint ||
      intent.amountRaw !== previous.amountRaw || intent.slippageBps !== previous.slippageBps) return null;

  const before = withinCostLimit(intent.amountRaw, choice.returnedRaw, choice.costBps);
  const now = returnedRaw ? withinCostLimit(intent.amountRaw, returnedRaw, choice.costBps) : null;
  // Reserve estimates are opt-in only while the comparison dialog is open.
  const strict = returnedRaw && !exposure?.pools.some(p => p.estimated) ? exposure : null;
  return { before, now, tvl: choice.capBps ? sellLimit(strict, choice.capBps) : null };
}
