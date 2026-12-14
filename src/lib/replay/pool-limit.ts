import Decimal from "decimal.js";
import { sellLimit } from "../market-risk/exit-review";
import { parsePool } from "../market-risk/observations";
import { BISON_SOL_USDC } from "../market-risk/policy";
import { matchRoute, sellExposure } from "../market-risk/route-exposure";
import { comparisonSizes, withinCostLimit } from "../order-size-comparison";
import { SOL_MINT, USDC_MINT } from "../solana-assets";
import { recordedPair } from "./recorded-pair";
import capture from "./punch-pool-limit.json";
import { PUNCH } from "./punch";

const costBps = 60;
const capBps = 5;

// Replay the two filters from the recorded comparison. Never fill the missing BisonFi TVL.
export function readPoolReplay(record = capture) {
  const at = Date.parse(record.poolObservedAt);
  if (record.source !== "coingecko-pro" || !Number.isFinite(at)) return null;
  const pool = parsePool(record.pool, { source: record.source, observedAt: at });
  if (!pool || pool.base !== PUNCH || pool.quote !== SOL_MINT || pool.dex !== "meteora" ||
      !pool.reserve || pool.activity.changePct === null) return null;

  const sizes = comparisonSizes("200000000");
  if (sizes.length !== record.orders.length) return null;
  const rows = [];
  for (const [i, { entry, exit }] of record.orders.entries()) {
    const intent = { inputMint: USDC_MINT, outputMint: PUNCH, amountRaw: sizes[i], slippageBps: 50 };
    if (entry.swapMode !== "ExactIn" || exit.swapMode !== "ExactIn" ||
        !recordedPair(entry, exit, intent, at, true)) return null;
    const hops = matchRoute(exit.routePlan, [{ ...pool, liquidity: null }], at);
    if (hops.length !== 2 || !hops[0].pool || hops[1].hop.ammKey !== BISON_SOL_USDC) return null;
    const exposure = sellExposure({ entry, exit: { ...exit, returnedRaw: exit.outAmount } }, hops);
    if (!exposure?.peak) return null;
    rows.push({
      spent: entry.inAmount, returned: exit.outAmount, slot: exit.contextSlot,
      cost: new Decimal(entry.inAmount).minus(exit.outAmount).mul(100).div(entry.inAmount).toString(),
      share: exposure.peak.pct.toSignificantDigits(6).toString(),
      costFits: withinCostLimit(entry.inAmount, exit.outAmount, costBps) === true,
      tvl: sellLimit(exposure, capBps),
    });
  }
  return { at, pool: pool.address, reserve: pool.reserve, changePct: pool.activity.changePct, costBps, capBps, rows };
}

/** This particular headline only makes sense if one size fits on cost and the measured pool rules it out. */
export function poolLimitCase() {
  const replay = readPoolReplay();
  if (!replay || !replay.rows[0]?.costFits || replay.rows[0].tvl !== "over" ||
      replay.rows.slice(1).some(row => row.costFits)) return null;
  return replay;
}

export type PoolReplay = NonNullable<ReturnType<typeof readPoolReplay>>;
