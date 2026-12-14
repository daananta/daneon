# Live Candles Multiplexer & Series (`src/lib/live-candles`)

## Overview
Process-level CoinGecko Pro `OnchainOHLCV` WebSocket hub (`CandleHub`) and pure OHLCV validation/merging utilities (`series.ts`) that multiplex live Solana pool candle streams across downstream viewers under shared API-budget and connection-capacity limits.

## Interface
- `[hub.ts:CandleHub]` — Multiplexing hub maintaining at most one upstream WebSocket subscription per `(pool, tf)` pair; constructed with `(budget, dial?)` and exposes `watch(pool, tf, ip, send): () => void` and `shutdown(): void` (used by `src/instrumentation.ts` on `SIGTERM`/`SIGINT`).
- `[hub.ts:candleHub]` — Process-global singleton accessor returning `globalThis.__daNeonCandles` (backed by `coinGeckoBudget()`).
- `[series.ts:BUCKET_SECONDS]` — Timeframe duration table in seconds (`"1m": 60`, `"5m": 300`, `"15m": 900`, `"1h": 3600`, `"4h": 14400`, `"1d": 86400`).
- `[series.ts:isChartTimeframe]` — Type guard verifying membership in `BUCKET_SECONDS`.
- `[series.ts:StreamStop]`, `[series.ts:CandleEvent]` — Stop reason union (`"budget" | "capacity" | "unavailable" | "disabled"`) and normalized downstream event union (`subscribed`, `heartbeat`, `snapshot`, `candles`, `lease-end`).
- `[series.ts:validBar]` — Validates candle bucket alignment, positive finite OHLC ordering, and finite non-negative volume.
- `[series.ts:parsePoolBar]` — Parses and validates a CoinGecko `"G3"` Solana base-token OHLCV payload into a `TerminalCandle` or `null`.
- `[series.ts:mergeLiveBar]` — Immutably appends a newer bucket or updates the current bucket without allowing time/volume regressions.
- `[series.ts:mergeHistory]` — Merges REST history candles with existing live bars while preserving forming/newer candles and optional pre-window history.
- `[series.ts:changedTail]` — Detects whether `next` differs from `previous` exclusively by updating the last bar or appending one strictly newer bar with identical prefix references.

## Invariants
- `[hub.ts:CandleHub.watch]` / `[hub.ts:CandleHub.shutdown]` — Enforces hard limits of `MAX_STREAMS = 4` concurrent feeds, `MAX_STREAMS_PER_IP = 2` distinct feeds per IP (env-overridable via `LIVE_CANDLES_MAX_STREAMS_PER_IP`), `MAX_VIEWERS = 96` total viewers, and `MAX_PER_IP = 8` viewers per IP (emitting `{ type: "snapshot", reason: "capacity" }` when exceeded); auto-unsubscribes any viewer on `send` exception or `"snapshot"` event and closes the upstream feed when `feed.viewers.size === 0`. `shutdown()` snapshots active feeds/viewers before notifying `{ type: "snapshot", reason: "unavailable" }`, terminates all sockets/timers, and clears all tracking maps.
- `[hub.ts:CandleHub.start]` / `[hub.ts:CandleHub.stopForBudget]` — Guards every `await` and `socket.send` (`readyState === WebSocket.OPEN` + `try/catch` + send callback) against post-disposal crashes, `.unref?.()`s flush/heartbeat intervals, requires `budget.canStream()` before dialing and on every 10s heartbeat, plus `budget.recordFrame()` on every WebSocket frame; budget exhaustion immediately sends `{ type: "snapshot", reason: "budget" }` to every viewer across all active feeds; enforces strict 4-phase handshake (`welcome` → `confirm` → `pool` → `live`), rejects `reject_subscription` or error `code >= 4000`, times out subscriptions after `10_000` ms or inactivity after `35_000` ms, flushes coalesced bars every `1000` ms, and emits only normalized `CandleEvent`s.
- `[hub.ts:connect]` — Requires non-empty `process.env.COINGECKO_API_KEY`; disables redirects and per-message deflate, caps payload at `32_768` bytes, and uses a `6000` ms handshake timeout.
- `[series.ts:validBar]` / `[series.ts:parsePoolBar]` — Accepted bars must satisfy `time % BUCKET_SECONDS[tf] === 0`, `low <= min(open, close)`, `max(open, close) <= high`, `volume >= 0`, `time <= floor(nowMs / 1000)`, and `now - time < BUCKET_SECONDS[tf] + 10`, with exact `ch === "G3"`, `n === "solana"`, `pa === pool`, `i === tf`, `to === "base"`.
- `[series.ts:mergeLiveBar]` / `[series.ts:mergeHistory]` / `[series.ts:changedTail]` — Timestamps remain strictly ascending and intra-bucket cumulative volume never decreases; stale or empty REST payloads leave `previous` unchanged, and REST snapshots never rewind a higher-volume forming candle or drop newer live buckets.

## Side Effects
- `[hub.ts:connect]` / `[hub.ts:CandleHub.start]` — Reads `process.env.COINGECKO_API_KEY`, opens outbound WebSocket connections to `wss://stream.coingecko.com/v1` with header `x-cg-pro-api-key`, transmits subscription/pool JSON frames, schedules and clears `setInterval` timers (1s flush, 10s heartbeat), terminates sockets on teardown, and calls `budget.canStream()` / `budget.recordFrame()`.
- `[hub.ts:CandleHub.watch]` — Mutates internal `feeds`, `clients`, and `viewers` tracking state and invokes caller `send` callbacks.
- `[hub.ts:candleHub]` — Lazily assigns `globalThis.__daNeonCandles`.

## Verification
- Run: `pnpm test`
