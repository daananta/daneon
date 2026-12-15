import { SOL_MINT } from "../solana-assets";
import { CONCENTRATION, MARKET, fresh } from "./policy";
import { matchRoute, sellExposure, type Legs } from "./route-exposure";
import { fading, selling } from "./trading-activity";
import { supportsEvents, type RoutePoolEvidence } from "./liquidity-flow";
import type { SelectedEvidence } from "./provider";

type Tape = NonNullable<SelectedEvidence["tape"]>;

type Signal =
  | { kind: "top10" | "maker"; value: number; pool?: never }
  | { kind: "sells" | "fading"; value: number; pool: string }
  | { kind: "outflow"; value: number; pool: string; hours: number }
  | ({ kind: "flagged"; value: number; pool: string } & Pick<Tape, "count" | "source" | "observedAt" | "first" | "last">);

function currentSample(tape: Tape | null | undefined, now: number) {
  return tape && fresh(tape.observedAt, now) && fresh(tape.last, now, 3_600_000) ? tape : null;
}

// A trade count is meaningful only relative to its own pool and sampling window.
function flaggedSwaps(pool: string, tape?: Tape | null): Signal[] {
  if (!tape?.flagged) return [];
  const { flagged, count, source, observedAt, first, last } = tape;
  return [{ kind: "flagged", pool, value: flagged, count, source, observedAt, first, last }];
}

function warnings(pool: RoutePoolEvidence, mint: string, now: number) {
  const signals: Signal[] = [];
  const recent = pool.liquidity && fresh(pool.liquidity.observedAt, now) ? pool.liquidity : null;
  for (const [hours, window] of [[1, recent?.hour], [24, recent?.day]] as const) {
    if (window?.outflowPct != null && window.outflowPct >= MARKET.netOutflowPct) {
      signals.push({ kind: "outflow", value: window.outflowPct, hours, pool: pool.address });
      break;
    }
  }
  signals.push(...flaggedSwaps(pool.address, pool.tape));
  const a = pool.activity;
  if (pool.base === mint && selling(a)) signals.push({ kind: "sells", value: a.sellPct!, pool: pool.address });
  if (fading(a)) signals.push({ kind: "fading", value: a.changePct!, pool: pool.address });
  return signals;
}

function poolIncomplete(pool: RoutePoolEvidence, now: number) {
  return !!pool.estimate || !pool.reserve || pool.activity.changePct === null ||
    (supportsEvents(pool.dex) && (!pool.liquidity?.day || !fresh(pool.liquidity.observedAt, now)));
}

/** Scope each observation independently. No scoring, price adjustment or signing decision. */
export function evaluateMarket(id: { address: string; base: string; quote: string }, rows: readonly Legs[],
  selected: SelectedEvidence | null, routes: readonly RoutePoolEvidence[], now: number, allowEstimate = false) {
  const verified = selected && selected.pool.address === id.address && selected.pool.base === id.base &&
    selected.pool.quote === id.quote && fresh(selected.pool.observedAt, now) ? selected : null;
  const pool = verified?.pool ?? null;
  const holders = verified?.holders && fresh(verified.holders.observedAt, now) &&
    fresh(verified.holders.updatedAt, now, MARKET.holderAgeMs) ? verified.holders : null;
  const tape = currentSample(verified?.tape, now);
  const quality = verified?.quality && fresh(verified.quality.observedAt, now) ? verified.quality : null;
  const common: Signal[] = [];
  // The wrapped mint measures WSOL accounts, not ownership of all native SOL.
  const wrappedSol = id.base === SOL_MINT;
  if (!wrappedSol && holders && holders.top10 >= CONCENTRATION.elevated) common.push({ kind: "top10", value: holders.top10 });
  const reference = pool ? warnings({ ...pool, tape: null }, id.base, now) : [];
  common.push(...reference.filter(s => s.kind === "outflow"));
  common.push(...flaggedSwaps(id.address, tape));
  if (tape && tape.count >= MARKET.minimumSample && tape.makerPct !== null && tape.makerPct >= MARKET.makerSharePct) {
    common.push({ kind: "maker", value: tape.makerPct });
  }
  common.push(...reference.filter(s => s.kind !== "outflow"));
  const incomplete = !pool || !holders || !tape || tape.flagged === null || tape.makerPct === null || poolIncomplete(pool, now);
  const available = routes.map(r => ({ ...r, tape: currentSample(r.tape, now) }));
  const choices = pool ? [{ ...pool, tape }, ...available] : available;
  const sizes = rows.map(r => {
    const entry = matchRoute(r.entry?.routePlan, choices, now);
    const exit = matchRoute(r.exit?.routePlan, choices, now);
    const all = [...entry, ...exit];
    const matched = all.filter(h => !!h.pool).length;
    const partial = !entry.length || !exit.length || matched < all.length ||
      all.some(h => h.pool && (poolIncomplete(h.pool, now) || h.pool.tape?.flagged == null));
    const byLeg = (list: typeof exit) => {
      const signals = list.flatMap(({ pool: p }) => p ? warnings(p, id.base, now) : []);
      // A slower first hop must not obscure verified withdrawals on a later hop.
      return signals.find(s => s.kind === "outflow") ?? signals.find(s => s.kind === "sells")
        ?? signals.find(s => s.kind === "fading") ?? signals[0] ?? null;
    };
    const exitSignal = byLeg(exit), entrySignal = byLeg(entry);
    const lead = common.find(s => s.kind === "top10") ?? exitSignal ?? entrySignal ?? common[0] ?? null;
    return { entry, exit, exposure: sellExposure(r, exit, allowEstimate, now), exitSignal, entrySignal, matched, total: all.length, lead,
      partial: partial || incomplete };
  });
  return { pool, holders, wrappedSol, tape, quality, incomplete, common, sizes };
}

export type MarketAssessment = ReturnType<typeof evaluateMarket>;
export type MarketSignal = Signal;
