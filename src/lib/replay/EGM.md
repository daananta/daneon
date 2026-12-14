# Recorded Market Replay Case Studies (`src/lib/replay`)

## Overview
Server-side deterministic evaluators and static JSON capture fixtures (`punch-market.json`, `punch-pool-limit.json`) that verify recorded CoinGecko Pro pool snapshots and Jupiter two-way swap quotes for dated PUNCH/USDC/SOL routing and pool-TVL-cap case studies without exposing live executable quotes to the UI.

## Interface
- `[recorded-pair.ts:recordedPair]` — Validates a recorded `(entry, exit)` quote pair against a `SwapIntent`, capture timestamp `asOf`, and optional per-hop atomic continuity (`amounts: boolean`).
- `[punch.ts:PUNCH]` — Constant PUNCH token mint address (`"NV2RYH954cTJ3ckFUpvfqaQXU4ARqqDH3562nFSpump"`).
- `[punch.ts:readPunchReplay]`, `[punch.ts:PunchReplay]` — Evaluates the recorded 50 USDC (`50000000` atoms) PumpSwap-to-Meteora PUNCH exit replay (`punch-market.json` by default), returning structured capture-time comparison metrics or `null`.
- `[pool-limit.ts:readPoolReplay]`, `[pool-limit.ts:poolLimitCase]`, `[pool-limit.ts:PoolReplay]` — Replays the 60 bps cost and 5 bps pool-TVL filters across `comparisonSizes("200000000")` on `punch-pool-limit.json` (by default); `poolLimitCase` additionally requires the headline single-passing-cost / over-TVL-cap outcome.
- `[punch-market.json]` — Static recorded fixture containing `asOf`, `selected` (`pool`, `holders`, `tape`), `routes`, `history` (`hour`, `day`, `trend`, `top`), `orders` (Jupiter quote pairs with `percent: 100` hops), and `refreshed`.
- `[punch-pool-limit.json]` — Static recorded fixture containing `poolObservedAt`, `source` (`"coingecko-pro"`), JSON:API-shaped `pool`, and `orders` (Jupiter `ExactIn` quote pairs with per-hop atomic `inAmount`/`outAmount`).

## Invariants
- `[recorded-pair.ts:recordedPair]` / `[recorded-pair.ts:pathMatches]` — Requires `entry.fetchedAt <= exit.fetchedAt <= asOf`, `comparisonIsCurrent(start, asOf)`, `matchesExactIn` on both entry and reversed exit (`amountRaw: entry.outAmount`), safe positive `contextSlot`, non-empty `ammKey`, non-self-loop continuous mint hops from `inputMint` to `outputMint`, and either exact unsplit atomic chaining (`amounts === true`) or `hop.percent === 100` (`amounts === false`, never inferring hop amounts from percentages).
- `[punch.ts:readPunchReplay]` / `[punch.ts:observation]` — Requires `coingecko-pro` `pumpswap` PUNCH/SOL selected pool with `fading` activity (`hourly >= 0`, `baseline > 0`, finite `changePct`); requires `"jupiter-live"` 6-decimal quotes passing `recordedPair(..., false)` with 2-hop exit `PUNCH -> SOL -> USDC` via `BISON_SOL_USDC`; enforces `asOf < refreshed.entry.fetchedAt`, original exit on `"Pump.fun Amm"` matched to `selected.pool` via `matchRoute`, and refreshed exit on `"Meteora DLMM"` backed by a `coingecko-pro` `meteora` entry in `record.routes`.
- `[pool-limit.ts:readPoolReplay]` / `[pool-limit.ts:poolLimitCase]` — Requires `coingecko-pro` source, finite `poolObservedAt`, valid `meteora` PUNCH/SOL pool with non-zero `reserve` and non-null `activity.changePct`, exact match against `comparisonSizes("200000000")`, `ExactIn` quotes passing `recordedPair(..., true)` at `50` bps slippage, 2-hop exit routing through the parsed Meteora pool and `BISON_SOL_USDC` (never filling missing BisonFi TVL), and non-null `exposure.peak`; `poolLimitCase` returns non-null only when row 0 has `costFits === true` and `tvl === "over"` while all larger rows have `costFits === false`.

## Side Effects
- None (pure deterministic validation and arithmetic over static JSON captures).

## Verification
- Run: `pnpm test`
