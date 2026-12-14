# DaNeon Live-Production Bug Remediation Plan (`PR 4.1` – `PR 4.3`)

**Baseline commit:** `050a026` (`main`, post PR 1.0–3.3 remediation; `1,132/1,132` tests passing, `0` runtime import cycles)  
**Companion codebase contracts:** Read [`src/lib/EGM.md`](../../src/lib/EGM.md) and [`docs/designs/single-node-remediation.md`](./single-node-remediation.md) (especially Section 0 Hard Prohibitions).  
**Execution rule:** Execute **strictly one PR per fresh Codex session**, in numeric order (`PR 4.1` → `PR 4.2` → `PR 4.3`). Every PR must finish with `pnpm test && pnpm run typecheck && pnpm lint && pnpm build && pnpm run check:cycles` all exiting `0` before committing locally on `main` (never `git push`).

---

## 0. Goals, Non-Goals & Hard Prohibitions (READ BEFORE WRITING ANY CODE)

### Goals
Close all **30 live-production bugs (`C-01` – `C-30`)** uncovered by EGM Goldfish audits and live CoinGecko Pro / Solana Mainnet RPC / Jupiter browser testing after PR 3.3 — fixing mock-vs-live peg, client clock-skew, cache-age stacking, LP venue verification, Demo settlement, schema parity, and frontend UX/state failures without compromising any existing security or fail-closed invariant.

### Non-Goals
- No architectural rewrites, no new external dependencies, no Vercel/multi-node changes.
- No weakening of Mainnet signing policy (`canSignMainnet("terminal", "jupiter")`) or on-chain verification gates.
- Do **not** weaken `walletLedger` (`src/lib/wallet-ledger.ts`): wallets with active DeFi positions (`positions.length > 0`) or partial snapshots remain `readOnly: true` (matching `README.md` and `demo-settlement.test.ts:136`).

### Hard Prohibitions (NEVER Violate)
1. **Carry forward ALL 7 Hard Prohibitions from [`docs/designs/single-node-remediation.md`](./single-node-remediation.md#hard-prohibitions-goldfish-verified-traps--never-violate).**
2. **NEVER weaken `fresh(observedAt, now)` (`src/lib/market-risk/policy.ts:16-18`) or `quoteIsCurrent(observedAt, now)` (`src/lib/ticket-quote.ts:8-10`) to accept `observedAt > now` globally.** Existing server-integrity tests (`financial-integrity.test.ts:146,175,225`, `market-risk.test.ts:149`) strictly require rejecting future server timestamps. Fix browser-vs-server clock skew strictly at the **client HTTP receipt boundary** via `src/lib/clock-skew.ts` (adjusting received timestamps using server HTTP `Date` vs client receipt time, clamped to `±30_000 ms`, while still rejecting tampered future timestamps).
3. **NEVER weaken `executionIssue()` 30s (`token-audit`) / 120s (`strategy` & `walletExecution`) staleness contracts** (`financial-integrity.test.ts:144-160`, `wallet-execution.test.ts:45`). Eliminate false staleness by fixing cache-age stacking (`poolMetadataCache` / `poolFullCache`), allowing pure locale-only recompilation without refreshing `observedAt` (never trusting future-dated snapshots past `Date.now()`), and adding an explicit user-triggered `"Refresh plan"` button in `GenUiPanel.tsx`.
4. **NEVER break `pnpm run check:cycles` (`0` runtime import cycles across `src/`).** Keep `src/lib/clock-skew.ts` as a zero-import pure leaf module, and keep `src/lib/demo/liquidity.ts` using `import type` only from `./settle`.
5. **NEVER weaken real depeg blocking (`$0.72` / `$1.04` in `financial-integrity.test.ts:206-224` & `wallet-execution.test.ts:50`).** Use strictly the `±0.005` (50 bps) USD peg band (`Math.abs(usd - 1) <= 0.005`, matching `src/terminal/swap-prefill.ts:21`).
6. **NEVER break out-of-boundary test suites** (`financial-integrity.test.ts`, `bison-reserves.test.ts`, `demo-settlement.test.ts`, `observation-integrity.test.ts`, `pr31-storage-migration.test.ts`, `wallet-execution.test.ts`). Every invariant below is specifically designed so zero out-of-boundary tests require modification.

---

## 1. PR Sequence

```text
PR 4.1 (Live Peg, Clock-Skew Leaf, Cache Stacking, LP Venue Verification, Backtest Tolerance & Schema Parity)
  └─▶ PR 4.2 (Demo Settlement Completeness, Unlisted Token Mints/Decimals, Wallet Surgery WSOL & Intent/Audit Fixes)
        └─▶ PR 4.3 (Swap Quote Freeze, Save/Load Backtest Integrity, Chat/Dockview/Compare/Whale/i18n UX Fixes)
```

---

## 2. Detailed PR Specifications

---

### PR 4.1 — Live Peg Band, Client Clock-Skew Normalization, Cache-Age Clamping, LP Venue & Schema Parity

**Goal:** Unblock live USD-denominated strategies (`C-01`), stop brand-new starter plans from failing as `"stale"` at `t = 0s` (`C-02`), make Raydium/Meteora/Orca LP resolution and fee verification work reliably on live RPC (`C-03`, `C-12`, `C-15`, `C-16`), eliminate live 90d backtest false `"price-mismatch"` / UTC-rollover failures (`C-06`), and align `/api/whiteboard-plan`, `/api/protocol-simulate`, & 6-decimal USDC quoting (`C-11`, `C-25`, `C-26`).

**File Boundary:**
- **Create:**
  - `src/lib/clock-skew.ts` (zero-import pure leaf module)
  - `src/lib/__tests__/pr41-live-data-integrity.test.ts`
- **Modify:**
  - `src/lib/strategy-ir/types.ts`
  - `src/lib/strategy-ir/compiler.ts`
  - `src/lib/strategy-ir/legs/loss-budget.ts`
  - `src/lib/strategy-ir/legs/spot.ts`
  - `src/lib/strategy-ir/legs/borrow.ts`
  - `src/lib/strategy-ir/legs/clmm-lp.ts`
  - `src/lib/strategy-ir/legs/dca.ts`
  - `src/lib/strategy-ir/legs/stake.ts`
  - `src/lib/strategy-ir/recompile.ts`
  - `src/lib/strategy-ir/evidence-fetcher.ts`
  - `src/lib/strategy-ir/plan-helpers.ts`
  - `src/lib/strategy-ir/lp-replay.ts`
  - `src/lib/strategy-ir/formula-helpers.ts`
  - `src/lib/genui/tools.ts`
  - `src/lib/genui/replay-series.ts`
  - `src/lib/coingecko.ts`
  - `src/lib/market-risk/pool-fees.ts`
  - `src/lib/market-risk/orca-fees.ts`
  - `src/lib/market-risk/kamino-reference.ts`
  - `src/lib/market-risk/tape.ts`
  - `src/lib/market-risk/liquidity-flow.ts`
  - `src/lib/market-risk/bison-reserves.ts`
  - `src/lib/solana-onchain.ts`
  - `src/lib/ticket-quote.ts`
  - `src/lib/market-risk/query.ts`
  - `src/components/terminal/usePoolFull.ts`
  - `src/app/api/terminal/pool-full/route.ts`
  - `src/app/api/whiteboard-plan/route.ts`
  - `src/app/api/protocol-simulate/route.ts`
  - **Tests to update:** `src/lib/__tests__/lp-replay.test.ts`, `src/lib/__tests__/pool-fees.test.ts`

**Actionable Steps:**

1. **50 bps USD Peg Band on Live CoinGecko Marks (`C-01`):**
   - In `src/lib/strategy-ir/compiler.ts:330` and `src/lib/strategy-ir/legs/loss-budget.ts:225`: replace `mark && mark.usd !== 1` with `mark && Math.abs(mark.usd - 1) > 0.005` (matching `src/terminal/swap-prefill.ts:21`). Live USDC ticks (`$0.99986` / `$0.99864`) now allow executable plans, while real depegs (`$0.72` / `$1.04`) still fail closed to `projectionOnly = "funding"`.

2. **Client Clock-Skew Leaf & Receipt-Boundary Normalization (`C-02` part A — zero weakening of `fresh()`/`quoteIsCurrent()`):**
   - Create `src/lib/clock-skew.ts` (strictly **zero imports**) exporting:
     ```ts
     export const MAX_CLOCK_SKEW_MS = 30_000;

     export function parseHttpDateMs(res: Pick<Response, "headers">): number | null {
       const header = res.headers.get("date");
       if (!header) return null;
       const ms = Date.parse(header);
       return Number.isFinite(ms) && ms > 0 ? ms : null;
     }

     export function normalizeServerTimestamp(
       serverObservedAt: number,
       serverNowMs: number | null | undefined,
       clientReceivedAt = Date.now(),
       httpDatePrecision = false,
     ): number

     export function normalizeObservedAtDeep<T>(
       value: T,
       serverNowMs: number | null | undefined,
       clientReceivedAt = Date.now(),
       httpDatePrecision = false,
     ): T
     ```
   - Exact behavior of `normalizeServerTimestamp`:
     - If `!Number.isFinite(serverObservedAt) || serverObservedAt <= 0`, return `serverObservedAt`.
     - If `serverNowMs == null || !Number.isFinite(serverNowMs) || serverNowMs <= 0`, return `serverObservedAt`.
     - **HTTP `Date` 1s truncation handling:** HTTP `Date` headers truncate milliseconds to `.000`, so a fresh server timestamp (`...850ms`) legitimately exceeds `parseHttpDateMs(res)` by `1..999 ms`. Let `const resolutionSlack = httpDatePrecision ? 999 : 0;`.
     - If `serverObservedAt > serverNowMs + resolutionSlack` (tampered/future server timestamp), return `serverObservedAt` **unchanged** so `fresh()`/`quoteIsCurrent()` still rejects it!
     - Otherwise compute `const ageMs = Math.max(0, serverNowMs - serverObservedAt);` and `const skew = serverNowMs - clientReceivedAt;`.
     - When `skew > 0 && skew <= MAX_CLOCK_SKEW_MS` (client clock lags server by up to 30s), return `clientReceivedAt - ageMs`; otherwise return `serverObservedAt`.
   - Exact behavior of `normalizeObservedAtDeep<T>`:
     - If `serverNowMs == null || !Number.isFinite(serverNowMs) || serverNowMs <= 0`, return `value` unchanged.
     - Recursively clone arrays and plain objects (`Object.getPrototypeOf(x) === Object.prototype || Object.getPrototypeOf(x) === null`), normalizing any own property named `"observedAt"` whose value is a `number` via `normalizeServerTimestamp(val, serverNowMs, clientReceivedAt, httpDatePrecision)`, while leaving all other keys (`through`, `slot`, etc.) untouched.
   - Wire into all 3 client receipt boundaries (NEVER use cached `json.fetchedAt` as `serverNowMs` on cached endpoints, because `cached.fetchedAt === cached.observedAt` and would erase real cache age):
     - `src/lib/ticket-quote.ts` (`readTicketQuote`, `L63-86`):
       - Before `observedQuote(...)`, verify server-time consistency first: `const rawFetchedMs = typeof data?.fetchedAt === "string" ? Date.parse(data.fetchedAt) : NaN;`. If `!Number.isFinite(rawFetchedMs) || quote.observedAt !== rawFetchedMs`, let `observedQuote(quote, data?.fetchedAt)` throw as before.
       - Otherwise compute `const serverNowMs = parseHttpDateMs(response);` and `const normMs = normalizeServerTimestamp(quote.observedAt, serverNowMs, Date.now(), true);`.
       - Call `return observedQuote({ ...quote, observedAt: normMs }, new Date(normMs).toISOString());` (keeps `quote.observedAt === Date.parse(fetchedAt)` satisfied in `observedQuote` while preserving exact `quoteIsCurrent` rejection when `serverNowMs` is null or tampered).
     - `src/components/terminal/usePoolFull.ts` (`L28-41`):
       - Export a reusable helper `normalizePoolFullPayload<T extends { poolDetail?: TerminalPoolDetail | null; fetchedAt?: string | null }>(json: T, serverNowMs: number | null, clientReceivedAt = Date.now()): T` (also consumed by `DaNeonWorkbench.tsx` in PR 4.3).
       - Use strictly `const serverNowMs = parseHttpDateMs(res);` (with `httpDatePrecision = true`, NEVER `Date.parse(json.fetchedAt)`!).
       - Normalize `json.poolDetail?.observation?.observedAt`, `json.poolDetail?.clmmObservation?.observedAt`, and `json.poolDetail?.feeObservation?.observedAt` when present (returning a shallow-cloned `poolDetail`), and normalize `fetchedAt` (`Number.isFinite(parsed) ? normalizeServerTimestamp(parsed, serverNowMs, clientReceivedAt, true) : null`).
     - `src/lib/market-risk/query.ts` (`marketRead`, `L1-13`):
       - Capture `const serverNowMs = parseHttpDateMs(response);` and return `normalizeObservedAtDeep(await response.json() as T, serverNowMs, Date.now(), true);`.

3. **Eliminate `149s > 120s` Cache-Age Stacking (`C-02` part B):**
   - In `src/lib/genui/tools.ts:64-72` (`poolMetadataCache.set`): clamp `expiresAt` to:
     ```ts
     const now = Date.now();
     const obs = data.observation?.observedAt;
     const maxByObs = typeof obs === "number" && Number.isFinite(obs) && obs > 0
       ? obs + 115_000 // MARKET.maxAgeMs (120_000) - 5_000 safety margin
       : now + POOL_METADATA_CACHE_TTL_MS;
     const expiresAt = Math.min(now + POOL_METADATA_CACHE_TTL_MS, maxByObs);
     if (expiresAt <= now) return this;
     ```
   - In `src/app/api/terminal/pool-full/route.ts:33-36, 309, 323, 568-573`:
     - Replace `stale-while-revalidate=30` in `POOL_FULL_CACHE_CONTROL` with `"public, s-maxage=15, max-age=10"`.
     - At `L568-573`: compute:
       ```ts
       const obsAt = poolDetail.observation?.observedAt ?? Date.parse(fetchedAt);
       const now = Date.now();
       const expiresAt = Number.isFinite(obsAt) && obsAt > 0
         ? Math.min(now + POOL_FULL_TTL_MS, obsAt + 110_000)
         : now + POOL_FULL_TTL_MS;
       if (expiresAt > now) {
         setBoundedMap(poolFullCache, pool, {
           data: { poolDetail, coinOverview },
           source: poolRes.source,
           fetchedAt,
           expiresAt,
         });
       }
       ```

4. **Fix `EN ↔ VI` Locale Recompilation on >120s / Persisted Specs (`C-02` part C):**
   - `src/lib/strategy-ir/types.ts`: add optional `now?: number;` to both `CompileStrategyOptions` (`L57-60`) and `LegCompileContext`.
   - `src/lib/strategy-ir/formula-helpers.ts:99-147`: add trailing optional `now = Date.now()` parameter to `stableMark(symbol, pools, now = Date.now())`, `resolveAssetPriceUsd(symbol, primary, poolBySymbol, now = Date.now())`, and `resolveAssetPriceExpr(symbol, primary, poolBySymbol, now = Date.now())`, forwarding `now` to every internal `stableMark` / `resolveAssetPriceUsd` call.
   - `src/lib/strategy-ir/compiler.ts`: compute `const now = options?.now ?? Date.now();` and pass `now` into `compileLossBudgetStrategy` (`LossBudgetCompileInput.now`), `stableMark(..., now)` (`L99`), `resolveAssetPriceExpr(..., now)` (`L103`), and `LegCompileContext` (`now`).
   - `src/lib/strategy-ir/legs/loss-budget.ts`: add optional `now?: number` to `LossBudgetCompileInput`, use `const now = input.now ?? Date.now();` and pass `now` into `stableMark` (`L77`) and `resolveAssetPriceUsd` (`L80`).
   - Forward `ctx.now` in all 5 leg compilers calling `resolveAssetPriceExpr` / `plannerBuyQuote`:
     - `src/lib/strategy-ir/legs/spot.ts:68, 76-77`: `resolveAssetPriceExpr(leg.asset, primary, poolBySymbol, ctx.now)` and `plannerBuyQuote(..., ir.capital.amount, ctx.now)`.
     - `src/lib/strategy-ir/legs/borrow.ts:90`: `resolveAssetPriceExpr(priceAxis, primary, poolBySymbol, ctx.now)`.
     - `src/lib/strategy-ir/legs/clmm-lp.ts:125`: `resolveAssetPriceExpr(leg.baseAsset, primary, poolBySymbol, ctx.now)`.
     - `src/lib/strategy-ir/legs/dca.ts:71`: `resolveAssetPriceExpr(leg.asset, primary, poolBySymbol, ctx.now)`.
     - `src/lib/strategy-ir/legs/stake.ts:59`: `resolveAssetPriceExpr("SOL", primary, ctx.poolBySymbol, ctx.now)`.
   - `src/lib/strategy-ir/recompile.ts:109-145` (`recompileGenUiSpecForLocale`):
     - Collect all finite positive `observedAt` timestamps from `source.market.primaryPool` and `source.market.pools` (`observation?.observedAt`, `clmmObservation?.observedAt`) plus `source.market.jupiter?.quote?.observedAt` (and `jupiterByMint` quotes if present).
     - Compute:
       ```ts
       const wallNow = Date.now();
       const maxObs = timestamps.length ? Math.max(...timestamps) : 0;
       const snapshotNow = maxObs > 0 && maxObs <= wallNow ? maxObs : wallNow;
       ```
       *(Capping against `wallNow` ensures a tampered future-dated snapshot NEVER bypasses `projectionReason`, satisfying Hard Prohibition #2.)*
     - Check `const blocked = projectionReason(spec, snapshotNow);` (blocking structurally damaged/truncated/future-dated specs while allowing pure translation of aged `>120s` snapshots).
     - Call `compileStrategyIR(validated.ir, evidence, { targetLocale, now: snapshotNow })`.
     - Preserve the original `spec.strategySource.market` timestamps and `spec.projectionOnly` untouched so pure locale switching NEVER refreshes observation timestamps or unlocks execution on a stale plan.

5. **Fix LP Venue Verification (`orca`, `raydium`, `meteora`) & RPC Batching/Negative-Cache (`C-03`, `C-12`, `C-15`):**
   - `src/lib/market-risk/pool-fees.ts:16-35`:
     - Update `matchesLpVenue`: `dex === venue || dex.startsWith(venue + "-") || dex.startsWith(venue + "_")` (handles underscore variants like `meteora_dlmm` / `orca_whirlpool`).
     - Widen `clmmVenue(dexId)` to recognize Meteora DLMM: `if (/^meteora(?:[-_]dlmm)?$/i.test(dexId)) return "meteora" as const;`.
     - Widen `ClmmObservation["venue"]` to `"orca" | "raydium" | "meteora"`.
   - `src/lib/strategy-ir/legs/loss-budget.ts:116-154` (preserves `financial-integrity.test.ts:192-199`!):
     - Gate `balancedPlan()` at `L116` on `if (!verified || !lpProtocol || ...)` (so unverified pools whose `dexId` is `"meteora-dlmm"` but whose `clmmObservation.venue` does not match `"meteora"` still return `[]`!).
     - Update protocol label at `L118`: `lpProtocol === "raydium" ? "Raydium CLMM" : lpProtocol === "meteora" ? "Meteora DLMM" : "Orca Whirlpool"`.
     - Update explorer URL at `L153`: `lpProtocol === "orca" ? "https://www.orca.so/pools" : lpProtocol === "meteora" ? "https://app.meteora.ag/dlmm" : "https://raydium.io/clmm/"`.
   - `src/lib/market-risk/orca-fees.ts`:
     - Define Meteora DLMM `LbPair` constants (verified against `@meteora-ag/dlmm` IDL `#[account(zero_copy)] #[repr(C)]`, zero runtime SDK import needed!):
       - `const METEORA_DLMM_PROGRAM_ID = "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo";`
       - `const METEORA_LB_PAIR_SIZE = 904;`
       - `const METEORA_LB_PAIR_DISCRIMINATOR = Buffer.from([33, 11, 49, 98, 181, 101, 177, 13]);`
     - In `checkClmm` (`L42-68`): insert `if (venue === "meteora")` **before** the Raydium branch at `L52`:
       - Validate via `account.extend({ owner: z.literal(METEORA_DLMM_PROGRAM_ID) }).safeParse(raw)`.
       - Decode `const data = Buffer.from(result.data.data[0], "base64");`.
       - Require `data.length === METEORA_LB_PAIR_SIZE` and `data.subarray(0, 8).equals(METEORA_LB_PAIR_DISCRIMINATOR)`.
       - Read `const binStep = data.readUInt16LE(80);` (require `binStep > 0`).
       - Read `const x = new PublicKey(data.subarray(88, 120)).toBase58();` and `const y = new PublicKey(data.subarray(120, 152)).toBase58();`.
       - Verify `x !== y && ((pool.baseMint === x && pool.quoteMint === y) || (pool.baseMint === y && pool.quoteMint === x))`, returning `{ clmmObservation }` on match or `null` otherwise.
     - In `readBatch` (`L70-89`):
       - Import `{ isRpcBackedOff, recordRpcFailure }` from `"../rpc-backoff"`.
       - Chunk `pools` into sub-arrays of `<= 10` accounts (`readChunk(chunk)`), running sequentially or in parallel and concatenating results in original order.
       - For each chunk, filter RPC candidates **BEFORE** slicing:
         ```ts
         const candidates = resolveSolanaRpcCandidates(process.env.SOLANA_RPC_URL)
           .filter(url => !isRpcBackedOff(url, "getMultipleAccounts"))
           .slice(0, 2);
         ```
       - Raise `AbortSignal.timeout(1800)` → `AbortSignal.timeout(3500)`.
       - On `!res.ok`, call `recordRpcFailure(url, "getMultipleAccounts", res.status, res.headers.get("retry-after"))` before `continue`.
     - In `clmmAccounts` (`L104-111`): **do NOT cache `null` results for 60s** — race-safely evict only if the map still holds this exact promise:
       ```ts
       const k = key(pool);
       const result = batch.then(values => {
         const val = values[index] ?? null;
         if (val === null && cache.get(k)?.result === result) cache.delete(k);
         return val;
       });
       setBoundedMap(cache, k, { at: now, result }, 128);
       jobs.set(k, result);
       ```
   - `src/lib/strategy-ir/lp-replay.ts:77-78`: replace literal `pool.dexId === "orca"` with `const venue = clmmVenue(pool.dexId); const dex: ClmmLpLeg["dex"] = canPlan && venue ? venue : "model";`.
   - `src/lib/strategy-ir/evidence-fetcher.ts`:
     - Import `comparePoolsActiveFirst` from `"@/lib/coingecko"` and `matchesLpVenue` from `"@/lib/market-risk/pool-fees"`.
     - At `L74-78` (single-LP backtest when `!selected`): require `candidates.length > 0 && new Set(candidates.map(p => p.baseMint)).size === 1 && new Set(candidates.map(p => p.quoteMint)).size === 1`, then pick `[...candidates].sort(comparePoolsActiveFirst)[0]`.
     - After `await Promise.all(req.poolSymbols.map(resolveSymbolPool))` (`L133`): inspect all `clmm-lp` legs in `ir.legs` with `leg.dex !== "model"`. For each leg, if no pool in `runner.evidence.pools` satisfies `isTrustedPoolForBaseSymbol(p, leg.baseAsset) && sameOnChainAsset(p.quoteSymbol, leg.quoteAsset) && matchesLpVenue(p.dexId, leg.dex)`, run `await runner.searchCoinGeckoPools({ query: leg.baseAsset, preset: inferSearchPreset(leg.baseAsset) })` (deduplicated by `leg.baseAsset.toUpperCase()`) so pinning an Orca chart never prevents discovering a Raydium or Meteora pool.
   - `src/lib/strategy-ir/plan-helpers.ts:245-281` (`buildStrategySourceSnapshot`, `C-12`):
     - Import `canonicalOnChainAsset` from `"./assets"` and `matchesLpVenue` from `"@/lib/market-risk/pool-fees"`.
     - Normalize both `wanted` symbols and `p.baseSymbol` via `canonicalOnChainAsset` (so `"SOL"` and `"WSOL"` always match).
     - Reserve slots (deduped by `pool.address`, cap `12`) in strict priority order:
       1. `primary.pool` and `evidence.primaryPool`.
       2. For each `clmm-lp` leg with `leg.dex !== "model"`, the first pool in `evidence.pools` matching `canonicalOnChainAsset(p.baseSymbol) === canonicalOnChainAsset(leg.baseAsset) && canonicalOnChainAsset(p.quoteSymbol) === canonicalOnChainAsset(leg.quoteAsset) && matchesLpVenue(p.dexId, leg.dex)`.
       3. One best pool per `wanted` canonical symbol (checking `evidence.poolsByMint` first, then `evidence.pools`).
       4. Backfill remaining `wanted` pools from `evidence.pools` and `evidence.poolsByMint` up to `12`.
   - `src/lib/market-risk/kamino-reference.ts:35, 75-145` (`C-15`):
     - Import `{ isRpcBackedOff, recordRpcFailure }` from `"../rpc-backoff"`.
     - Filter RPC candidates via `!isRpcBackedOff(url, "getMultipleAccounts")` **before** `.slice(0, 2)`.
     - In `resolveAccounts`: split `addresses` into chunks of `<= 10`; for each candidate endpoint, fetch all chunks (calling `recordRpcFailure(url, "getMultipleAccounts", res.status, res.headers.get("retry-after"))` on `!res.ok` and aborting that endpoint if any chunk fails or returns mismatched length), then merge by concatenating `result.value` arrays in order and using `slot = Math.min(...chunkSlots)`.
     - Store `{ at: number; ttlMs: number; value: Promise<KaminoReference> }` in `cache`, setting `ttlMs = 60_000` when `value.rpc !== null` and `ttlMs = 5_000` when `value.rpc === null` (updating `fresh(cache.at, now, cache.ttlMs)`).

6. **Live OHLCV Replay Tolerance, UTC Rollover & Solana Block-Time Skew (`C-06`, `C-16`):**
   - `src/lib/genui/replay-series.ts:9`: widen `QUOTE_RELATIVE_TOLERANCE` from `1e-6` to `5e-3` (0.5%, realistic cross-endpoint CoinGecko OHLCV rounding while still catching swapped/wrong-quote pairs). Update `src/lib/__tests__/lp-replay.test.ts:822` `quoteScale: 1.000002` → `1.006`.
   - `src/lib/coingecko.ts:720-759`:
     - Add helper:
       ```ts
       function seriesErrorWithGrace(candles: OhlcvCandle[], through: number, step: number, now = Date.now()) {
         const err = seriesError(candles, through, step);
         if (err === "stale-history" && now - through * 1000 < 600_000) {
           return seriesError(candles, through - step, step);
         }
         return err;
       }
       ```
     - Use `seriesErrorWithGrace(entry.data, boundary(now, step), step, now)` inside `current()` (`L720-723`) AND use the pre-fetch `through` (not a new `boundary(Date.now(), step)`) in `seriesErrorWithGrace(candles, through, step)` at `L746-749` so requests spanning or arriving within 10 min after a 4h/UTC-day boundary never falsely fail `"stale-history"` or bust the cache.
   - `src/lib/market-risk/tape.ts:29`: allow `+15_000` ms Solana validator `block_timestamp` skew above `read.observedAt` (`ts > read.observedAt + 15_000`).
   - `src/lib/market-risk/liquidity-flow.ts:27-32`: initialize `let oldest = read.observedAt + 15_000;` while leaving `if (ts > oldest) return null; oldest = ts;` intact (allows `+15s` block-time skew on the newest event while preserving strict monotonic non-increasing order across subsequent events).
   - `src/lib/market-risk/bison-reserves.ts:56-62, 110-113` (preserves `bison-reserves.test.ts:37-39, 104-105`!):
     - Keep `at` (RPC slot timestamp) and `solAt` strict at `MARKET.maxAgeMs` (`120_000`).
     - Relax **only** `usdcAt` (flat stablecoin whose CoinGecko `last_updated_at` regularly lags >2 min) to `900_000` ms (`fresh(usdcAt, now, 900_000)`).
     - Change `L62` from `observedAt: Math.min(solAt, usdcAt, at)` to `observedAt: Math.min(solAt, at)` (so `bison-reserves.ts:111` and `provider.ts:89` do not reject a fresh valuation just because `usdcAt` is 3 min old).
     - When `load()` resolves `null`, cap negative-cache lifetime to `5_000` ms (not `30_000` ms).

7. **Schema Parity, `USD_PEGGED_MINTS` Reuse & 6-Decimal Rounding (`C-11`, `C-25`, `C-26`):**
   - `src/app/api/whiteboard-plan/route.ts:173-178, 195-197, 212-221`:
     - Add `specId: z.string().max(80).optional()` to `ExecutionFlowConfigSchema`.
     - Raise `poolAddress` max length from `64` to `80` (`L197`), `amountFormula`/`tokenAmountFormula`/`collateralAmountFormula` max length from `300` to `500`, and `loopIterations` max from `12` to `20` (matching `genui-engine.ts`).
   - `src/app/api/protocol-simulate/route.ts:56-61`: delete hardcoded `USD_PEGGED_INPUT_MINTS` and import `USD_PEGGED_MINTS` from `@/lib/solana-assets`.
   - 6-decimal USDC normalization across **all 3** entry points (ensure `import Decimal from "decimal.js";` in each):
     - `src/lib/solana-onchain.ts:851-868` (`fetchJupiterLiveQuote`): guard `if (!Number.isFinite(amountUsd) || amountUsd <= 0) throw new RangeError("Invalid USDC quantity");`; compute `const normalizedUsd = new Decimal(amountUsd).toDecimalPlaces(6, Decimal.ROUND_HALF_UP).toNumber(); const atoms = new Decimal(normalizedUsd).mul(1e6).toNumber(); if (!Number.isSafeInteger(atoms) || atoms <= 0) throw new RangeError("Invalid USDC quantity");`; replace every downstream use of `amountUsd` at `L856, 861, 868` (`buildComparisonSizes(normalizedUsd)`, `[normalizedUsd]`, `sizes.indexOf(normalizedUsd)`, `sizes[i] === normalizedUsd`) with `normalizedUsd`.
     - `src/lib/ticket-quote.ts:49-59` (`plannerBuyQuote`): guard `if (!Number.isFinite(usdc) || usdc <= 0) return null;`; compute `const normalizedUsdc = new Decimal(usdc).toDecimalPlaces(6, Decimal.ROUND_HALF_UP).toNumber(); const atoms = new Decimal(normalizedUsdc).mul(1e6).toNumber(); if (!Number.isSafeInteger(atoms) || atoms <= 0 || ...) return null;` (note: `observation-integrity.test.ts:129` `0.012344` vs `0.012345` still returns `null` because `atoms` differs!).
     - `src/lib/genui/tools.ts:617-631` (`checkJupiterExecution`): guard `Number.isFinite(args.amountUsd) && args.amountUsd > 0`; compute `const normalizedUsd = new Decimal(args.amountUsd).toDecimalPlaces(6, Decimal.ROUND_HALF_UP).toNumber(); const atoms = new Decimal(normalizedUsd).mul(1e6).toNumber();` and pass `normalizedUsd` to `formatUsdCompact` and `plannerBuyQuote(bundle, args.outputMint, normalizedUsd)`.

**Test Plan (`pr41-live-data-integrity.test.ts` + updates to `lp-replay.test.ts` & `pool-fees.test.ts`):**
- `compileStrategyIR` & `compileLossBudgetStrategy` produce executable specs (`projectionOnly === undefined`) when live USDC `quotePriceUsd` is `0.99986` or `0.99864`, and still lock to `"funding"` on `$0.72` / `$1.04`.
- `normalizeServerTimestamp` normalizes a 5s-behind client clock cleanly (including HTTP `Date` 1s truncation where `serverObservedAt = serverNowMs + 600`), while refusing tampered `serverObservedAt > serverNowMs + 999` (HTTP Date) or `> serverNowMs` (ms precision).
- `readTicketQuote` succeeds when client lags 5s behind HTTP `Date` while rejecting tampered future timestamps; `normalizePoolFullPayload` normalizes `poolDetail.observation.observedAt`, `clmmObservation.observedAt`, and `feeObservation.observedAt` without erasing cache age.
- `poolMetadataCache.set` clamps `expiresAt` to `observation.observedAt + 115_000` and ignores already-stale pools.
- `recompileGenUiSpecForLocale` translates a >120s-old v2 spec (and a >30s-old `token-audit` spec with live Jupiter quote) cleanly between `en` and `vi` without changing `observedAt`, while still blocking future-dated tampered snapshots.
- `checkClmm` verifies valid 904-byte Meteora DLMM `LbPair` accounts (`venue: "meteora"`) and rejects wrong owner/discriminator/length/binStep/mints (`pool-fees.test.ts`); `orca-fees.ts` chunks >10 pools, filters backoff before slicing, and does not cache `null` for 60s.
- `buildStrategySourceSnapshot` preserves `PAXG`/`jitoSOL`, `WSOL`, and explicit LP venue pools even when `evidence.pools` starts with 12 `SOL/*` pools.
- `seriesErrorWithGrace` accepts a 1-bar grace window within 10 min after a UTC/4h boundary; `valueBisonInventory` accepts 5-min-old `usdcAt` when `solAt`/`at` are fresh while still rejecting stale `solAt`.
- `/api/whiteboard-plan` preserves `executionFlowConfig.specId` and accepts 400-char formulas, 80-char `poolAddress`, and 15 loop iterations.
- `fetchJupiterLiveQuote` / `plannerBuyQuote` / `checkJupiterExecution` handle `1000 / 3` cleanly without `RangeError`.

**Verification Gate:** `pnpm test && pnpm run typecheck && pnpm lint && pnpm build && pnpm run check:cycles`

---

### PR 4.2 — Demo Settlement Completeness, Unlisted Token Mints/Decimals, Wallet Surgery & Audit/Intent Fixes

**Goal:** Fix all 3 Demo settlement blockers (`C-07`, `C-08`, `C-09`), fix unlisted token mint/decimal handling (`C-13`, `C-14`), fix Kamino repay trade logging (`C-24`), fix Wallet Surgery live USDC peg & `"WSOL"` identity (`C-01`/`C-10`), and polish Vietnamese borrow parsing & Token Audit Mint/Freeze surfacing (`C-30`).

**File Boundary:**
- **Create:** `src/lib/__tests__/pr42-demo-execution.test.ts`
- **Modify:**
  - `src/lib/protocol-simulate.ts`
  - `src/lib/protocol-tx/clmm.ts`
  - `src/lib/demo/settle.ts`
  - `src/lib/demo/liquidity.ts`
  - `src/lib/demo/lending.ts`
  - `src/lib/demo/run.ts`
  - `src/lib/strategy-ir/plan-helpers.ts`
  - `src/lib/strategy-ir/types.ts`
  - `src/lib/strategy-ir/compiler.ts`
  - `src/lib/strategy-ir/lowering.ts`
  - `src/lib/strategy-ir/lowering-steps.ts`
  - `src/lib/strategy-ir/legs/reserve-trigger.ts`
  - `src/lib/strategy-ir/legs/borrow.ts`
  - `src/lib/strategy-ir/legs/supply.ts`
  - `src/lib/strategy-ir/legs/spot.ts`
  - `src/lib/strategy-ir/widget-builder.ts`
  - `src/lib/genui/presets/wallet-surgery.ts`
  - `src/lib/harness/intent.ts`

**Actionable Steps:**

1. **Support Token-to-Token Jupiter Swaps in Demo Settlement (`C-07`):**
   - `src/lib/protocol-simulate.ts:223-245` (`verifiedDemoSwap`):
     - Define `const isTokenToToken = inputMint !== USDC_MINT && outputMint !== USDC_MINT;`.
     - Replace `(sell ? outputMint : inputMint) !== USDC_MINT` at `L233` with `(!isTokenToToken && (sell ? outputMint : inputMint) !== USDC_MINT)`.
     - Replace `(!sell && inAmountUi !== amountUsd)` at `L242` with:
       ```ts
       (isTokenToToken
         ? !(tokenQty !== undefined && tokenQty > 0 && inAmountUi === tokenQty && outAmountUi > 0)
         : (!sell && inAmountUi !== amountUsd))
       ```
       *(Exact match on `inAmountUi === tokenQty`, matching `exactAmountUi` at `L240-241` and `settle.ts:132`.)*
   - `src/lib/demo/settle.ts:148-158`:
     - Detect `const isTokenToToken = inputMint !== USDC_MINT && outputMint !== USDC_MINT;`.
     - Require `if (!verified || ((sell || isTokenToToken) && held?.decimals !== verified.inputDecimals)) throw mismatch;`.
     - When `isTokenToToken`, call `requireQuantity(input, verified.inputDecimals); requireQuantity(output, verified.outputDecimals);` and settle via `executePaperAssetSwap(wallet, { ...evidence, fromMint: inputMint, fromSymbol: held?.symbol ?? step.inputSymbol, fromAmount: input, toMint: outputMint, toSymbol: step.outputSymbol, toPoolAddress: spotPool, toDecimals: verified.outputDecimals, toAmount: output, notionalUsd: amountUsd, side: "buy" })`.

2. **Scale Demo CLMM LP Deposits Across BOTH Base & Quote Legs Only When Prep-Swap Linked (`C-08`, preserving `demo-settlement.test.ts:258-266` & zero cycles):**
   - `src/lib/demo/settle.ts` (before calling `settleLiquidity`, reusing the loan-credit logic from `L101-119`):
     - Compute `maxUsdcAvailable`: if `step.fundingSource === "borrowed"` or `step.fundingSource === "lp-prep"` with a borrowed parent loan, compute `Math.min(wallet.usdcBalance, remainingLoanCredit)`; otherwise `wallet.usdcBalance`.
     - Pass `maxUsdcAvailable` as the 3rd parameter to `settleLiquidity(book, order, maxUsdcAvailable)` (**do NOT** add any runtime import of `./settle` inside `./liquidity.ts` — keep `import type` only so `check:cycles` stays at `0`).
   - `src/lib/demo/liquidity.ts:51-73` (`settleLiquidity(book, order, maxUsdcAvailable?: number)`):
     - Apply base + quote balance scaling **strictly when `received` is present** (a linked prep swap — the `C-08` rounding-deficit case; standalone underfunded LP deposits with `received === null` remain fail-closed so `demo-settlement.test.ts:265` stays green!):
       ```ts
       if (received) {
         const baseHeld = book.wallet.positions[mint]?.amount ?? 0;
         const usdcCap = maxUsdcAvailable ?? book.wallet.usdcBalance;
         scale = Decimal.min(
           scale,
           new Decimal(baseHeld).div(split.baseTokenAmount),
           new Decimal(usdcCap).div(split.quoteUsdAmount),
         );
       }
       ```
     - Reject if `scale.lte(0)`.
     - Fix `available()` at `L63-64` so proportional scaling applies to the received leg too:
       ```ts
       received?.mint === asset
         ? Math.min(quantity(requested, places), received.quantity)
         : quantity(requested, places)
       ```
     - Reject if `baseQty <= 0 || quoteQty <= 0 || bookedUsd <= 0`.

3. **Fix IR-Compiled Kamino `repay-debt` Demo Settlement & Trade History (`C-09`, `C-24`):**
   - `src/lib/demo/lending.ts:16-24` (`repay`):
     - Set `const targetsLoan = Boolean(run?.steps.some(s => ids.includes(s.stepId) && (Boolean(s.demoReceipt?.debtKey) || s.actionKind === "kamino-borrow" || s.actionKind === "kamino-collateral")));` (so an unexecuted borrow dependency never silently repays a different loan).
     - When `matches.length === 0 && !targetsLoan`:
       1. First check if `run?.steps` has executed steps whose `demoReceipt?.debtKey` matches loans currently in `loans` — if uniquely 1 loan matches, select it.
       2. Otherwise if `loans.length === 1`, select `loans[0]`.
   - `src/lib/demo/settle.ts:81-99` (`applyFunding`):
     - When `sources.length === 0` inside the `inputs` loop, check:
       ```ts
       const reserveParent = Boolean(
         step.actionKind === "kamino-repay" &&
         run?.steps.some(s => parents.has(s.stepId) && s.state === "executed" && s.protocol === "reserve")
       );
       ```
     - When `reserveParent` is `true`, allow spending wallet USDC directly without consuming a swap `demoReceipt` (and exempt `reserveParent` from `L99`'s `if (inputs.length && !receipt.consumed?.length)` throw).
   - `src/lib/demo/settle.ts:206-214`:
     - Replace `const [first, second] = receipt.changes; const credit = first.quantity > 0 ? first : second;` with:
       ```ts
       const debit = receipt.changes.find(c => c.account === "wallet" && c.quantity < 0)
         ?? receipt.changes.find(c => c.quantity < 0)
         ?? receipt.changes[0];
       const credit = receipt.changes.find(c => c.quantity > 0);
       ```
     - Set `outAmountUi: credit ? Math.abs(credit.quantity) : 0` and `outSymbol: credit?.symbol ?? step.outputSymbol` (never recording negative `outAmountUi`).

4. **Evidence-Backed Mint Resolution for Unlisted Tokens & Decimal Safety (`C-13`, `C-14`):**
   - `src/lib/strategy-ir/plan-helpers.ts`: export `resolveMintFromEvidence(symbol: string, evidence?: GatheredEvidence, primary?: PrimaryAssetBinding): string | undefined` that:
     1. Returns `resolveKnownMint(symbol)` if defined.
     2. Checks `primary` (`canonicalOnChainAsset(primary.symbol) === canonicalOnChainAsset(symbol)`) and returns `primary.mint`.
     3. Collects distinct mints from `evidence?.pools` (and `Object.values(evidence?.poolsByMint ?? {})`) where `isTrustedPoolForBaseSymbol(pool, symbol)` (`pool.baseMint`) or `canonicalOnChainAsset(pool.quoteSymbol) === canonicalOnChainAsset(symbol)` (`pool.quoteMint`); returns the mint if and only if uniquely 1 distinct mint is found.
   - `src/lib/strategy-ir/types.ts`: add optional `resolveMint?: (symbol: string) => string | undefined;` to `LegCompileContext`.
   - `src/lib/strategy-ir/lowering.ts`: add optional `resolveMint?: (symbol: string) => string | undefined;` to `LowerExecutionPlanInput` (optional so `legs/loss-budget.ts:187` remains valid untouched) and forward it into `lowering-steps.ts`.
   - `src/lib/strategy-ir/compiler.ts`: bind `const resolveMint = (symbol: string) => resolveMintFromEvidence(symbol, evidence, primary);` and pass `resolveMint` in both `LegCompileContext` and `lowerExecutionPlan`.
   - Wire `(ctx.resolveMint ?? resolveKnownMint)(sym)` / `(resolveMint ?? resolveKnownMint)(sym)` into:
     - `src/lib/strategy-ir/lowering-steps.ts` (`L30, 80-82, 132-133`)
     - `src/lib/strategy-ir/legs/reserve-trigger.ts` (`L49, 198, 269, 298-299`)
     - `src/lib/strategy-ir/legs/borrow.ts` (`L220-221`)
     - `src/lib/strategy-ir/legs/supply.ts` (`L76`)
     - `src/lib/strategy-ir/legs/spot.ts` (`L50`)
   - `src/lib/demo/run.ts:33, 47`:
     - Import `type { PaperWalletState } from "@/lib/paper-wallet";` and update signature to `export function pinDemoPlan(entries: readonly Entry[], scale = 1, wallet?: Pick<PaperWalletState, "positions"> | null): DemoPlan`.
     - At `L47`, resolve decimals via `wallet?.positions[step.inputMint]?.decimals ?? KNOWN_MINT_DECIMALS[step.inputMint] ?? 6` (never `18`).
   - `src/lib/protocol-simulate.ts:252-301` (`computeClmmDepositPreview`) & `src/lib/protocol-tx/clmm.ts:1046-1081, 1477-1511, 1895-1930`:
     - Add `baseDecimals?: number;` to the 5th `options` parameter of `computeClmmDepositPreview`, clamping base token decimals via:
       ```ts
       const maxBaseDec = safeSpot >= 1 ? 6 : 4;
       const baseDec = Number.isInteger(options?.baseDecimals)
         ? Math.min(Math.max(0, options!.baseDecimals!), maxBaseDec)
         : maxBaseDec;
       ```
     - In `src/lib/protocol-tx/clmm.ts`, return `baseDecimals` from each `withFailoverConnection` block:
       - Orca (`L1046`): `isInvertedStableBase ? tokenB.decimals : tokenA.decimals`
       - Raydium (`L1477`): `isInvertedStableBase ? poolInfo.mintB.decimals : poolInfo.mintA.decimals`
       - Meteora (`L1895`): `isInvertedStableBase ? tokenYDecimals : tokenXDecimals`
       and forward `baseDecimals: built.baseDecimals` into `computeClmmDepositPreview(..., { ..., baseDecimals: built.baseDecimals })` at `L1075, L1504, L1923`.

5. **Wallet Surgery Live Peg & `"WSOL"` Fix (`C-01`, `C-10` — preserving `walletLedger` safety):**
   - `src/lib/genui/presets/wallet-surgery.ts:353`: replace `h.priceUsd !== 1` with `Math.abs(h.priceUsd - 1) > 0.005` (`0.72` still blocked; live `$0.99986` USDC passes).
   - `src/lib/genui/presets/wallet-surgery.ts:357`: replace `solPool.baseSymbol.toUpperCase() !== "SOL"` with `!["SOL", "WSOL"].includes(solPool.baseSymbol.toUpperCase())`.

6. **Vietnamese Borrow Intent & Token-Audit Mint/Freeze Surface (`C-30`):**
   - `src/lib/harness/intent.ts:166-168`: when `borrow === true` and `ltv` wasn't already matched, match `/\bvay\s+(\d+(?:[.,]\d+)?)\s*%(?!\s*(?:apr|apy)\b)/i` (no trailing `\b` after `%`) so `"vay 40% USDC trên Kamino"` / `"vay 40% trên Kamino"` cleanly extracts `ltv = 40`.
   - `src/lib/strategy-ir/widget-builder.ts:185-202`: in `token-audit` alert message, check:
     ```ts
     const oc = evidence.risk?.mint === primary.mint && evidence.risk.onChain?.ok
       ? evidence.risk.onChain
       : null;
     ```
     When `oc && oc.mintAuthority === null && oc.freezeAuthority === null` and the base message does not already contain `/mint\/freeze/i`, append `isVi ? " · Mint/Freeze: Đã hủy" : " · Mint/Freeze: Revoked"`, and wrap the final `message` in `clipConcise(msg, 240)` (respecting `GenUiWidgetSpecSchema`'s `max(240)`).

**Test Plan (`pr42-demo-execution.test.ts`):**
- Demo settles `SOL → mSOL` (`protocol: "jupiter"`, non-USDC↔non-USDC) via `executePaperAssetSwap` cleanly, while rejecting mismatched `held.decimals` or `inAmountUi !== tokenQty`.
- Full-balance `$1,000` Demo wallet executing a prep-swap-linked `SOL/USDC LP ±10%` (where prep swap rounds up `$475.58` leaving `$524.42` vs `$524.4205` LP quote) scales both base & quote legs proportionally without `"Insufficient Demo USDC"`; standalone underfunded LP (`received === null`) remains rejected.
- IR-compiled Kamino `supply/stake → borrow → reserve-trigger repay` settles `repay-debt` cleanly in Demo (including passing `applyFunding` via `reserveParent`) and records non-negative `outAmountUi` in `PaperTradeRecord`, while refusing to repay a different loan when an unexecuted borrow dependency is targeted.
- Unlisted token (`FARTCOIN`) strategy carries its exact `inputMint`/`outputMint` through lowering (never defaulting to `SOL_MINT`), `pinDemoPlan(entries, 1, wallet)` uses `wallet.positions[mint].decimals` (falling back to `6`, never `18`), and `computeClmmDepositPreview` respects `options.baseDecimals` (e.g., `baseDecimals: 0` or `2`).
- `buildWalletSurgerySpec` accepts USDC priced at `$0.99986` and `"WSOL"` SOL pool while still rejecting `$0.72` USDC.
- `readIntent("100 SOL: stake JitoSOL rồi vay 40% USDC trên Kamino", "vi")` extracts `borrow: true, ltv: 40`; `token-audit` widget for clean WIF surfaces `Mint/Freeze` status within 240 chars.

**Verification Gate:** `pnpm test && pnpm run typecheck && pnpm lint && pnpm build && pnpm run check:cycles`

---

### PR 4.3 — Terminal Swap Quote Freeze, Save/Load Backtest Integrity & Frontend UX Polish

**Goal:** Eliminate every remaining frontend runtime/UX cockroach: background TVL swap aborts (`C-04`), `/save → /load` backtest corruption (`C-05`), false `/load` success chat turns (`C-17`), tab-switch discarding AI responses (`C-18`), narrow-screen drawer overflow (`C-19`), 45s `"Stale pool price"` flicker & missing Swap error/retry wiring (`C-20`), infinite `Syncing ...` on failed `pool-full` (`C-21`), blank `0/0` detached ExecutionFlow & Trades rAF bug (`C-22`), `ComparePanel` expired cache & frozen rows 5–6 (`C-23`), UTC-midnight `BreakingPointPanel` (`C-27`), duplicate Whale/Chat fallback (`C-28`), `EN ↔ VI` localization gaps (`C-29`), and a working 1-click `"Refresh plan"` button on stale GenUI banners (`C-02`).

**File Boundary:**
- **Create:** `src/lib/__tests__/pr43-frontend-ux.test.tsx`
- **Modify:**
  - `src/whiteboard/types.ts`
  - `src/components/terminal/right-panel/useTicketQuote.ts`
  - `src/components/terminal/TerminalRightStats.tsx`
  - `src/panels/terminal/TerminalPanel.tsx`
  - `src/store/workbenchStore.ts`
  - `src/components/workbench/right/RightAiChatPane.tsx`
  - `src/components/workbench/right/RightSidebar.tsx`
  - `src/components/workbench/DockviewWorkspace.tsx`
  - `src/components/workbench/DaNeonWorkbench.tsx`
  - `src/panels/genui/GenUiPanel.tsx`
  - `src/panels/execution/ExecutionFlowPanel.tsx`
  - `src/panels/compare/ComparePanel.tsx`
  - `src/panels/whale/WhalePanel.tsx`
  - `src/panels/portfolio/PortfolioPanel.tsx`
  - `src/components/genui/BreakingPointPanel.tsx`

**Actionable Steps:**

1. **Freeze `useTicketQuote` While Executing Swaps (`C-04`):**
   - `src/components/terminal/right-panel/useTicketQuote.ts:18, 27-55`:
     - Update signature to `export function useTicketQuote(key: string | null, query: string, paused = false)`.
     - Return early at `L28`: `if (!key || paused) return;` and update effect deps at `L48` to `[key, query, revision, paused]`.
     - Update `L55` to `isQuoteFetching: !!key && !paused && fetching === key` (so interrupting an in-flight quote with `paused = true` never leaves `isQuoteFetching` stuck `true`).
   - `src/components/terminal/TerminalRightStats.tsx:581`: pass `executing` (`swapSigning || paperExecuting`) as the 3rd arg: `useTicketQuote(ticketKey, query, executing)`.

2. **Preserve CLMM LP 90d Backtest Candles Across `/save` → `/load` (`C-05`):**
   - `src/store/workbenchStore.ts:238-276`:
     - Change `function stripBulkyBacktestCandlesFromGraph` to `export function stripBulkyBacktestCandlesFromGraph`.
     - Deterministic retention rule per widget:
       ```ts
       const keepCandles =
         widget.strategy === "clmm-lp" &&
         Array.isArray(widget.candles) &&
         widget.candles.length <= 120;
       if (keepCandles && widget.goldCandles === undefined) return widget;
       const { goldCandles: _dropGold, ...rest } = widget;
       return { ...rest, ...(keepCandles ? {} : { candles: [] }) };
       ```

3. **Fix `RightAiChatPane` Slash Outcome, Stale-Board Guard & Duplicate Fallback (`C-17`, `C-18`, `C-28`):**
   - `src/components/workbench/right/RightAiChatPane.tsx:715-723`: when `typeof outcome === "string" && outcome.trim().length > 0`, store `text: outcome` and **omit** optimistic `textVi`/`textEn` (so failed `/load nonexistent` renders the real error string instead of `"Loaded workspace 'nonexistent'."`).
   - `src/components/workbench/right/RightAiChatPane.tsx:1170-1175`: restrict stale rejection to `(result.action === "update_genui" || result.action === "mutate_params" || pinnedTarget !== null) && stale`.
   - `src/components/workbench/DaNeonWorkbench.tsx:1661-1732` (`handlePlanApplied`): protect concurrent user tabs when a non-in-place response arrives after tabs were opened during streaming:
     - When `result.action === "tail_chain" || result.action === "branch"`: preserve all nodes in `curState.graph.nodes` whose `id` is not in `finalIdSet` (excluding `genui-app` nodes explicitly deduped by exact title match against `newlyAddedNodes` wallet-rebalance nodes) and union `curState.graph.edges` not already in `finalEdges`.
     - When `result.action === "replace"` and `curState.graph.nodes.length > 0` (cold-start pool bootstrap completed mid-stream): keep `curState.graph.nodes` and append non-`pool-root` `newlyAddedNodes` plus their edges instead of clobbering the bootstrapped chart tab.
   - `src/components/workbench/right/RightAiChatPane.tsx:1791-1793`: **delete** the redundant footer fallback text `<span>` at `L1791-1793` completely (keep the Retry button at `L1794-1812`). `L1529-1533` already renders the fallback notice when `!showAuditDisclosure`, and `L1739-1749` already renders it inside `<details>` when `showAuditDisclosure` — guaranteed single render with zero empty `<span>`.

4. **Fix `RightSidebar` Narrow-Viewport Width Overflow (`C-19`):**
   - `src/components/workbench/right/RightSidebar.tsx:21-27, 65-119, 215-231`:
     - Add `const [isDesktopViewport, setIsDesktopViewport] = useState(true);` (SSR-safe since `drawerWidth` starts `null`, leaving `drawerStyle` `undefined` on SSR).
     - Update `setIsDesktopViewport(window.innerWidth >= 1024)` inside the existing mount `Promise.resolve().then(...)` (`L88-103`) and inside `handleWindowResize` (`L105-113`, only clamping `latestWidthRef.current` while `desktop` is true so narrow → wide restores the user's desktop width).
     - In `clampSidebarWidth`: compute `const isDesktop = window.innerWidth >= 1024; const viewportMax = isDesktop ? ... : Math.min(360, Math.floor(window.innerWidth * 0.92)); const floor = isDesktop ? AI_SIDEBAR_MIN_WIDTH : Math.min(AI_SIDEBAR_MIN_WIDTH, viewportMax);` and clamp to `[floor, viewportMax]`.
     - At `L215-218`: `const drawerStyle = isDesktopViewport && drawerWidth !== null ? ({ "--ai-drawer-w": \`\${drawerWidth}px\` } as React.CSSProperties) : undefined;`.

5. **Fix `DockviewWorkspace`, `DaNeonWorkbench` & `TerminalPanel` Pool-Full / Hydration / Layout Bugs (`C-20`, `C-21`, `C-22`, `C-02`):**
   - `src/components/workbench/DockviewWorkspace.tsx`:
     - Add **optional** props to `DockviewWorkspaceProps` (`L240-287`, optional so `pr31-storage-migration.test.ts:83-91` stays green untouched!):
       ```ts
       failedHydratePools?: Record<string, string>;
       onRetryHydratePool?: (poolAddress: string) => void;
       ```
     - At `L2024-2047`: pass `error={poolFullQuery.isError ? (poolFullQuery.error instanceof Error ? poolFullQuery.error.message : "Failed to load pool") : null}` and `onRetry={() => void poolFullQuery.refetch()}` to `<TerminalRightStats>`, and change `poolPriceStale` to `Boolean(poolFullQuery.isError || poolFullQuery.data?.stale)` (removing `poolFullQuery.isStale` so `JupiterSwapForm.tsx:541` stops flickering `"Stale pool price. Comparison paused."` every 45s).
     - At `L2153-2169`: when `!ownPool`, check `const hydrateErr = node.poolAddress ? failedHydratePools?.[node.poolAddress] : undefined;`. If truthy, render:
       ```tsx
       <PanelState
         status="error"
         title={t(`Không thể tải ${node.title}`, `Failed to load ${node.title}`)}
         description={hydrateErr}
         onRetry={onRetryHydratePool && node.poolAddress ? () => onRetryHydratePool(node.poolAddress) : undefined}
       />
       ```
     - At `L1098`: align `statsW` floor with `CORE_STATS_ID`'s `minimumWidth: 292` (`Math.max(292, ...)` instead of `280`).
     - At `L1194-1209` (inside the rAF callback): resolve the active dynamic node (`api.panels.find(p => p.id.startsWith(DYNAMIC_PANEL_PREFIX) && p.api.isActive)` → `extractNodeIdFromPanelId` fallback to `useWorkbenchStore.getState().selectedNodeId` → lookup in `useWorkbenchStore.getState().graph.nodes`):
       - If `activeNode?.kind === "pool-root"`: `tradesPanel.group.api.setSize({ height: tradesH });`
       - Else if `activeNode?.kind === "portfolio"`: skip resizing `tradesPanel`.
       - Else: `tradesPanel.group.api.setSize({ height: TRADES_COLLAPSED_HEIGHT }); setBottomSnapStage("compact");`.
   - `src/panels/terminal/TerminalPanel.tsx:158, 348-373` (Board-mode parity for `C-20`):
     - Change `const stalePrice = Boolean(isError || poolFullData?.stale);` (removing `isStale`), and pass `error={isError ? (error instanceof Error ? error.message : "Failed to load pool") : null}` and `onRetry={() => void refetch()}` to `<TerminalRightStats>`.
   - `src/components/workbench/DaNeonWorkbench.tsx`:
     - Import `parseHttpDateMs` from `"@/lib/clock-skew"` and `normalizePoolFullPayload` from `"@/components/terminal/usePoolFull"`.
     - At all 3 direct `/api/terminal/pool-full` fetch sites (`L483-487`, `L790-795`, `L1491-1492`): normalize JSON via `normalizePoolFullPayload(data, parseHttpDateMs(res))` before calling `marketSnapshot(data, addr)` so lagging client clocks never reject hydrated pools.
     - At `L464-502`:
       - Add `const [failedHydratePools, setFailedHydratePools] = useState<Record<string, string>>({});`.
       - In the `for (const addr of needed)` loop: `if (hydratingPoolsRef.current.has(addr) || failedHydratePools[addr]) continue;` (prevents infinite retry loops!). Include `failedHydratePools` in the `useEffect` deps.
       - Preserve failure reason (`!res.ok` → `HTTP ${res.status}`, `data?.stale` → `"Stale pool snapshot"`, `!hydratedPool` → `"Pool metadata unavailable"`, catch → error message); on failure delete `addr` from `hydratingPoolsRef` and record in `failedHydratePools`; on success clear `addr` from both `hydratingPoolsRef` and `failedHydratePools`.
       - Add `handleRetryHydratePool = useCallback((addr: string) => { hydratingPoolsRef.current.delete(addr); setFailedHydratePools(prev => { if (!(addr in prev)) return prev; const next = { ...prev }; delete next[addr]; return next; }); }, []);` and pass `failedHydratePools` and `onRetryHydratePool={handleRetryHydratePool}` to `<DockviewWorkspace>`.

6. **1-Click `"Refresh plan"` Button on Stale GenUI Banner, Detached `ExecutionFlowPanel` & `pinDemoPlan` Wallet Decimals (`C-02`, `C-14`, `C-22`):**
   - `src/whiteboard/types.ts:72`: add `sourcePrompt?: string;` to `WhiteboardNodeItem`.
   - `src/components/workbench/DaNeonWorkbench.tsx:1625-1635` (`handlePlanApplied`): rename `_prompt` to `prompt` and stamp `sourcePrompt` on newly created `genui-app` nodes without overwriting an existing `sourcePrompt` on `update_genui` edits:
     ```ts
     const trimmedPrompt = prompt.trim();
     const sourcePrompt =
       existing?.sourcePrompt ??
       (n.kind === "genui-app" && trimmedPrompt ? trimmedPrompt : undefined);
     ```
   - `src/panels/genui/GenUiPanel.tsx:1183-1185`:
     - Add helper `buildFallbackRefreshPrompt(spec, values, isVi)` returning a canonical prompt string for legacy saved specs lacking `node?.sourcePrompt` (`holdings-audit` when `walletLabel === "Demo"` or `*.sol`, `token-audit`, `loss-budget`, and single-leg `clmm-lp` replay; returns `null` if unsynthesizable).
     - Compute `const refreshPrompt = node?.sourcePrompt?.trim() || buildFallbackRefreshPrompt(effectiveSpec, values, isVi);`.
     - Change the stale banner wrapper `<p role="status">` (`L1183`) to `<div role="status" className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-400/25 bg-amber-400/10 px-3 py-2 text-xs text-amber-200">` and render:
       ```tsx
       {projection === "stale" && onRunPrompt && refreshPrompt && (
         <button
           type="button"
           data-testid="genui-refresh-plan-btn"
           disabled={isAiRunning}
           onClick={() => onRunPrompt(refreshPrompt)}
           className="shrink-0 rounded border border-amber-300/40 bg-amber-400/15 px-2.5 py-1 text-[11px] font-medium text-amber-100 hover:bg-amber-400/25 disabled:opacity-50"
         >
           {t("Cập nhật dữ liệu", "Refresh plan")}
         </button>
       )}
       ```
   - `src/panels/execution/ExecutionFlowPanel.tsx`:
     - Import `PanelState` from `"@/components/ui/PanelState"`.
     - Pass `paperWallet` as the 3rd arg to all 4 `pinDemoPlan(...)` calls (`L656, 659, 1216, 2612`, adding `paperWallet` to the `useMemo` deps at `L656`).
     - Place `if (!linkedGenUiNode?.genUiApp)` **after** the `useMemo` hooks at `L4826` (right before `if (!resolvedPool)` to respect Rules of Hooks), rendering:
       ```tsx
       <PanelState
         status="empty"
         title={isVi ? "Tab mô phỏng liên kết đã đóng" : "Linked simulation tab closed"}
         description={isVi ? "Mở lại hoặc tạo kế hoạch mới để chạy các bước thực thi." : "Reopen or create a new plan to run execution steps."}
       />
       ```

7. **Fix `ComparePanel`, `WhalePanel`, `BreakingPointPanel` & `EN ↔ VI` Localization Gaps (`C-23`, `C-27`, `C-28`, `C-29`):**
   - `src/panels/compare/ComparePanel.tsx:53-58, 361-405`:
     - In `getCachedMultiCompare`: require `cached.expiresAt > Date.now()` (evicting and returning `undefined` if expired).
     - In `useQuery({...})` (`L361-365`): add guarded getter:
       ```ts
       initialDataUpdatedAt: () => {
         const cached = cacheKey ? MULTI_COMPARE_CACHE.get(cacheKey) : undefined;
         return cached && cached.expiresAt > Date.now()
           ? cached.expiresAt - MULTI_COMPARE_TTL_MS
           : undefined;
       },
       ```
     - Directly below `tick3` (`L386`), unconditionally call:
       ```ts
       const tick4 = useLiveMintTick(rawItems[4]?.pool.baseMint ?? null);
       const tick5 = useLiveMintTick(rawItems[5]?.pool.baseMint ?? null);
       ```
       and add `[rawItems[4]?.pool.baseMint, tick4]`, `[rawItems[5]?.pool.baseMint, tick5]` to `entries` (`L393-398`) plus `tick4, tick5` to the `useMemo` deps (`L405`).
   - `src/panels/whale/WhalePanel.tsx:4, 604-627, 700-716`:
     - Import `useQueryClient` from `"@tanstack/react-query"` and initialize `const queryClient = useQueryClient();`.
     - Remove unused `refetch` destructuring at `L611` (prevents `@typescript-eslint/no-unused-vars`).
     - Add guarded `initialDataUpdatedAt` getter using `CROSS_INTEL_CACHE.get(cacheKey)` + `CROSS_INTEL_TTL_MS`.
     - In `handleForceRefresh` (`L700-716`): replace `await refetch()` with `const fresh = await fetchCrossIntelCached(..., { force: true }); if (fresh && cacheKey) queryClient.setQueryData(["cross-intel", cacheKey], fresh);` (single fetch for both live and fallback responses!).
   - `src/components/genui/BreakingPointPanel.tsx:92-93`:
     - Import `MAX_CLOCK_SKEW_MS` from `"@/lib/clock-skew"` and compare against the observation's UTC day (allowing the `MAX_CLOCK_SKEW_MS` UTC-midnight boundary window when `marketRead` normalizes a lagging client clock):
       ```ts
       const obsDay = data?.history ? Math.floor(data.history.observedAt / (DAY_SEC * 1000)) * DAY_SEC : 0;
       const skewedDay = data?.history ? Math.floor((data.history.observedAt + MAX_CLOCK_SKEW_MS) / (DAY_SEC * 1000)) * DAY_SEC : 0;
       const hist = data?.history && fresh(data.history.observedAt, now, 300_000) &&
         (data.history.through === obsDay || data.history.through === skewedDay) ? data.history : null;
       ```
   - Localization polish (`C-29`):
     - `src/panels/portfolio/PortfolioPanel.tsx:1721`: `isVi ? \`B${st.stepNumber}\` : \`S${st.stepNumber}\``.
     - `src/panels/execution/ExecutionFlowPanel.tsx:4353, 4377, 4785-4796`:
       - `L4353`: `{t("Đơn vị tính toán", "Compute Units")}`.
       - `L4377`: `: t("Chương trình", "Program")`.
       - `L4785-4796`: translate fallback popped-out title via existing `localizeGenUiTitle(curTitle.replace(/^(?:(?:Quy trình|Luồng thực thi|Flow|Execution Flow)\s*[·:\-]\s*)+/i, "").trim(), locale)` and add `locale` to the `useEffect` deps (`L4796`).
     - `src/components/workbench/DockviewWorkspace.tsx:380-401`: mirror EN→VI persisted tab title rules after `enDcaMatch` in exact priority order (match `^([^·:]+?)\s+Risk\s+Check(\s*[·:]\s*(.+))?$` BEFORE `^([^·:]+?)\s+Check(\s*[·:]\s*(.+))?$`, then chain `.replace` for `Borrow X`, `X Collateral`, `N-Tranche`, `Demo Wallet`, `Pre-Trade`, `Rebalance`, `Strategy`, `Hedge`, `Ladder`, `Dip`, `Take Profit`, `Stop Loss`, `Gold`).

**Test Plan (`pr43-frontend-ux.test.tsx`):**
- `useTicketQuote` does not re-fetch when `query` (`reserveUsd`) changes while `paused === true`, and sets `isQuoteFetching` to `false` when `paused` interrupts an in-flight request.
- `stripBulkyBacktestCandlesFromGraph` retains `<= 120` `clmm-lp` candles (passing `replayBindingIssue(spec) === undefined` after `/save` → `/load`) while still stripping `goldCandles` and non-LP candles.
- `RightAiChatPane` renders the actual error string (not `"Loaded workspace ..."`) when `/load` returns an error string; switching tabs during a `tail_chain` AI response does not discard the response or wipe tabs opened mid-stream; fallback reason renders once (not twice).
- `GenUiPanel` renders `data-testid="genui-refresh-plan-btn"` on `projection === "stale"` and calls `onRunPrompt(node.sourcePrompt)` on click.
- `ComparePanel`'s `getCachedMultiCompare` rejects expired entries (`expiresAt <= Date.now()`).
- `BreakingPointPanel` accepts valid 90d `data.history.through` matching `data.history.observedAt`'s UTC day (and `+MAX_CLOCK_SKEW_MS` UTC-midnight skew window) even after client crosses `00:00 UTC`.

**Verification Gate:** `pnpm test && pnpm run typecheck && pnpm lint && pnpm build && pnpm run check:cycles`
