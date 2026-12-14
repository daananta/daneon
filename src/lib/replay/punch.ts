import Decimal from "decimal.js";
import { BISON_SOL_USDC } from "../market-risk/policy";
import { matchRoute } from "../market-risk/route-exposure";
import { fading } from "../market-risk/trading-activity";
import { SOL_MINT, USDC_MINT } from "../solana-assets";
import { recordedPair } from "./recorded-pair";
import capture from "./punch-market.json";

export const PUNCH = "NV2RYH954cTJ3ckFUpvfqaQXU4ARqqDH3562nFSpump";
const intent = { inputMint: USDC_MINT, outputMint: PUNCH, amountRaw: "50000000", slippageBps: 50 };

function observation({ entry, exit }: typeof capture.orders[number], asOf: number) {
  const at = Date.parse(exit.fetchedAt);
  if (entry.source !== "jupiter-live" || exit.source !== "jupiter-live" ||
      entry.outputDecimals !== 6 || exit.outputDecimals !== 6 ||
      !recordedPair(entry, exit, intent, asOf, false)) return null;
  const cost = new Decimal(entry.inAmount).minus(exit.outAmount).mul(100).div(entry.inAmount);
  const [venue, bridge] = exit.routePlan;
  if (exit.routePlan.length !== 2 || venue.inputMint !== PUNCH || venue.outputMint !== SOL_MINT ||
      bridge.ammKey !== BISON_SOL_USDC || bridge.inputMint !== SOL_MINT || bridge.outputMint !== USDC_MINT) return null;
  return {
    at, returnedRaw: exit.outAmount, cost: cost.toFixed(6), slot: exit.contextSlot,
    route: [venue.dexLabel === "Pump.fun Amm" ? "PumpSwap" : venue.dexLabel, bridge.dexLabel].join(" → "),
  };
}

/** A dated case study, evaluated at capture time on the server. No order or usable quote crosses into the UI. */
export function readPunchReplay(record = capture) {
  const { pool } = record.selected;
  const original = record.orders.find(order => order.entry.inAmount === intent.amountRaw);
  if (!original || pool.source !== "coingecko-pro" || pool.dex !== "pumpswap" ||
      pool.base !== PUNCH || pool.quote !== SOL_MINT) return null;

  const at = Date.parse(record.asOf);
  const first = observation(original, at);
  const next = observation(record.refreshed, Date.parse(record.refreshed.exit.fetchedAt));
  const nextVenue = record.refreshed.exit.routePlan[0]?.ammKey;
  if (!first || !next || !(at < Date.parse(record.refreshed.entry.fetchedAt)) ||
      original.exit.routePlan[0].dexLabel !== "Pump.fun Amm" ||
      record.refreshed.exit.routePlan[0].dexLabel !== "Meteora DLMM" ||
      !record.routes.some(p => p.address === nextVenue && p.base === PUNCH && p.quote === SOL_MINT &&
        p.source === "coingecko-pro" && p.dex === "meteora")) return null;

  const exit = matchRoute(original.exit.routePlan, [{ ...pool, source: pool.source }], at);
  const { hourly, baseline } = pool.activity;
  const changePct = (hourly / baseline - 1) * 100;
  if (!exit[0]?.pool || !Number.isFinite(changePct) || hourly < 0 || baseline <= 0 ||
      !fading({ ...pool.activity, changePct })) return null;

  return {
    first, next, spendRaw: intent.amountRaw, seconds: Math.round((next.at - first.at) / 1000),
    pool: pool.address, hourly, baseline, changePct,
  };
}

export type PunchReplay = NonNullable<ReturnType<typeof readPunchReplay>>;
