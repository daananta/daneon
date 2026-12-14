import { amount, MARKET, time } from "./policy";

type Counts = { buys?: unknown; sells?: unknown };
export interface WindowInputs {
  pool_created_at?: unknown;
  volume_usd?: { h1?: unknown; h6?: unknown };
  transactions?: { h1?: Counts; h6?: Counts };
}

function count(n: unknown) {
  const value = amount(n);
  return Number.isSafeInteger(value) ? value : null;
}

/** h6 includes h1. Require six hours of pool life and a usable baseline. */
export function activity(raw: WindowInputs, at: number) {
  const buys = count(raw.transactions?.h1?.buys);
  const sells = count(raw.transactions?.h1?.sells);
  const buy6 = count(raw.transactions?.h6?.buys);
  const sell6 = count(raw.transactions?.h6?.sells);
  const hourly = amount(raw.volume_usd?.h1);
  const six = amount(raw.volume_usd?.h6);
  const total = buys !== null && sells !== null ? buys + sells : null;
  const sellPct = total && sells !== null ? sells / total * 100 : null;
  const baseline = hourly !== null && six !== null && six > hourly &&
    at - time(raw.pool_created_at) >= 6 * 3_600_000 &&
    buys !== null && sells !== null && buy6 !== null && sell6 !== null &&
    buy6 >= buys && sell6 >= sells && buy6 + sell6 - buys - sells >= MARKET.minimumPriorTrades
    ? (six - hourly) / 5 : null;
  const change = baseline && hourly !== null ? (hourly / baseline - 1) * 100 : null;
  const changePct = change !== null && Number.isFinite(change) ? change : null;
  return { hourly, baseline, changePct, buys, sells, sellPct };
}

export type Activity = ReturnType<typeof activity>;

export function selling(a: Activity) {
  return a.sellPct !== null && a.sellPct >= MARKET.sellSharePct &&
    a.buys !== null && a.sells !== null && a.buys + a.sells >= MARKET.minimumSample;
}

export function fading(a: Activity) {
  return a.changePct !== null && a.changePct <= -MARKET.changePct;
}
