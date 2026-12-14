# DaNeon Single-Node Remediation & v1 Decommissioning Plan

**Baseline commit:** `f1ee188` (`main`) · **Deployment target:** Single-node Docker / VPS (`node server.js`, single sticky Node.js process behind Nginx/Caddy/Traefik)  
**Companion codebase contracts (already in repo):** Read [`src/lib/EGM.md`](../../src/lib/EGM.md) and its 10 child `EGM.md` files for grounded interfaces, invariants, and side effects of `src/lib`.  
**Execution rule:** Execute **strictly one PR per fresh Codex session**, in numeric order (`PR 1.0` → `PR 3.3`). Every PR must finish with `pnpm test`, `pnpm exec tsc --noEmit --incremental false`, `pnpm lint`, and `pnpm build` all exiting `0` before committing.

---

## 0. Goals, Non-Goals & Hard Prohibitions (READ BEFORE WRITING ANY CODE)

### Goals
1. Close all **17 verified Blockers** across security, fail-closed pre-trade audits, single-node stability/crashes, cache poisoning, data corruption, and number parsing.
2. Harden single-node Docker/VPS execution (`globalThis` shared state, session-fixation fix, per-IP SSE stream cap, global concurrency + LLM daily circuit breaker, clean `SIGTERM` shutdown, safe Nginx reverse-proxy contract).
3. Remove **~4,500–5,500 LOC of dead/parallel v1 code** (`a2ui-bridge`, `AGENT_TOOLS`/`executeToolCall`, unused `quant-calculator` modes, dead fallback specs, `QuantPanel` 6 unreachable modes, write-only `dock_layout_v1`, ~1,900 LOC unreachable Mainnet signing code in `ExecutionFlowPanel`/`PortfolioPanel`/`api/protocol-tx`/`api/solana-send`, and the 1,085-LOC legacy keyword-heuristic branch in `execution-flow.ts`).
4. Bring [`README.md`](../../README.md) to 100% factual alignment with the running code.

### Non-Goals (Out of Scope — Do Not Implement)
- No Vercel Serverless or multi-replica distributed state (Redis/Postgres); single-node in-memory restart drops active `HarnessSession`s and `Undo` revisions (documented operational limit).
- No live wallet signing outside `canSignMainnet("terminal", "jupiter")` (`src/lib/execution-policy.ts`).
- No IndexedDB rewrite of Demo paper-wallet persistence (keep `localStorage` + Web Locks v2).
- No big-bang rewrite of `Cycle SCC #1` into 5 rigid layers or splitting of God-files (`ExecutionFlowPanel`, `DynamicGenUiRenderer`, `PortfolioPanel`, `execution-flow.ts`, `genui-engine.ts`, `protocol-tx/clmm.ts`) beyond the dead-code deletions specified below.

### Hard Prohibitions (Goldfish-Verified Traps — NEVER Violate)
1. **NEVER ban `CreateIdempotent` (`1`) in `src/lib/verify-swap-transaction.ts:91`.** Jupiter Swap v1 (`/swap/v1/swap`) always emits `CreateIdempotent` (`1`) for WSOL ATAs; banning byte `1` breaks 100% of live Mainnet SOL-in/SOL-out swaps. Keep `bytes[0] === 0 || bytes[0] === 1` (pre-existing WSOL closure is guarded server-side in `src/lib/swap-rpc.ts:36-41`).
2. **NEVER introduce `HttpOnly` cookies, `conversationId`, or `resetConversation` flags on `/api/whiteboard-plan`.** Keep 128-bit server-minted opaque `sessionId`s stored per-tab in `sessionStorage` and fix session fixation at `src/lib/harness/session-store.ts:170`.
3. **NEVER delete `src/lib/genui/localize-spec.ts`.** `buildWalletSurgerySpec` (`src/lib/genui/presets/wallet-surgery.ts`) uses `walletExecution` (no `strategySource`) and requires `localizeGenUiSpecForLocale` for EN↔VI toggling.
4. **NEVER delete `src/lib/protocol-tx/jupiter.ts` (`buildJupiterProtocolTx`) or `src/lib/protocol-tx/*`.** `buildJupiterProtocolTx` is called by `src/lib/protocol-tx/jito.ts:279` (instant-unstake fallback) and `src/lib/protocol-tx/*` powers `/api/protocol-simulate`. Keep Jupiter build modes explicitly separated (`"signable-legacy"` in `jupiter-swap/route.ts` vs `"dry-run-v0"` in `protocol-tx/jupiter.ts`).
5. **NEVER remove the `publicnode.com` 10-account chunker on `Connection` in `src/lib/protocol-tx/rpc.ts:200-250`.** Third-party DeFi SDKs (`@raydium-io/raydium-sdk-v2`, `@orca-so/whirlpools-sdk`, `@meteora-ag/dlmm`, `@kamino-finance/klend-sdk`) invoke `connection.getMultipleAccountsInfo` internally.
6. **NEVER add `ARG NEXT_PUBLIC_SOLANA_RPC_URL` or hardcoded `NODE_OPTIONS=--max-old-space-size=1536` to `Dockerfile`, and NEVER switch fonts to `next/font/google` (breaks offline Docker builds & `globals.css:77-78`) or emit static HSTS unconditionally in `next.config.ts`.**
7. **NEVER abort shared `inFlight*` promises using one caller's `request.signal` and NEVER evict running `inFlight*` entries via `setBoundedMap`.** Use independent deadline controllers on shared fetches (individual callers race their own `request.signal`) and return HTTP `503` + `Retry-After` when `inFlight.size >= MAX_INFLIGHT`.

---

## 1. Phase / PR Dependency Sequence

```text
PR 1.0 (Vitest TSX harness)
  └─▶ PR 1.1 (Security, error redaction & fail-closed gates)
        └─▶ PR 1.2 (SSE crash/lease, store hydration, confirm/budget/symbol fixes)
              └─▶ PR 1.3 (Data/cache integrity, solana-assets SSOT, math/parsing, README)
                    └─▶ PR 2.1 (globalThis singletons, session/SSE/LLM/concurrency DoS guards, gateway unification)
                          └─▶ PR 2.2 (Single-node Docker, instrumentation SIGTERM, next.config, .env.example)
                                └─▶ PR 3.1 (Delete pure dead v1: a2ui, AGENT_TOOLS, quant-calculator, fallbacks, QuantPanel shim, storage)
                                      └─▶ PR 3.2 (Delete ~1,900 LOC unreachable Mainnet UI/route signing & fix execution/graph/chat races)
                                            └─▶ PR 3.3 (Delete 1,085 LOC legacy execution-flow heuristics, hoist eval, cycle ratchet)
```

---

## 2. Detailed PR Specifications

---

### PR 1.0 — Enable React/DOM Component Testing (`.test.tsx`) in Vitest

**Goal:** Enable DOM component tests *before* modifying UI components in PRs 1.1–3.3 without affecting existing Node-runtime crypto/API tests.

**File Boundary:**
- **Modify:** `package.json`, `pnpm-lock.yaml`, `vitest.config.ts`
- **Create:** `src/lib/__tests__/ui-harness-smoke.test.tsx`

**Actionable Steps:**
1. Add devDependencies to `package.json`: `@vitejs/plugin-react`, `happy-dom`, `@testing-library/react`. Add convenience scripts `"typecheck": "tsc --noEmit --incremental false"` and `"verify:replays": "node scripts/verify-replays.mjs"`.
2. Update `vitest.config.ts`:
   - Add `plugins: [react()]` from `@vitejs/plugin-react` and keep root `resolve.alias`.
   - Use Vitest 5 `test.projects` (**do NOT use `test.environmentMatchGlobs`**, which was removed in Vitest 4+/5.1.2 and fails `tsc --noEmit`):
     ```ts
     test: {
       projects: [
         { extends: true, test: { name: "node", environment: "node", include: ["src/**/__tests__/**/*.test.ts"] } },
         { extends: true, test: { name: "dom", environment: "happy-dom", include: ["src/**/__tests__/**/*.test.tsx"] } },
       ],
     }
     ```
3. Create `src/lib/__tests__/ui-harness-smoke.test.tsx` rendering a minimal React component with `@testing-library/react` (`render`, `cleanup`) to prove TSX + `happy-dom` execution works alongside Node tests.

**Verification Gate:**
- `pnpm test` passes all existing 927 tests + 1 new TSX smoke test.
- `pnpm run typecheck && pnpm lint && pnpm build` exit `0`.

---

### PR 1.1 — Security Redaction, Fail-Closed Audit Gates, `strategySource` Preservation & Wallet/Cache Race Fixes

**Goal:** Eliminate credential leaks (B1), all 4 fail-open audit/execution safety bypasses (B2–B5 — including stopping `element-patch.ts` from deleting `strategySource` so Inspect-to-Edit never breaks execution), wallet overwrite/resurrection races (B6), and cross-user `/api/solana-intel` cache poisoning (B7).

**File Boundary:**
- **Create:** `src/lib/error-sanitize.ts`, `src/lib/__tests__/pr11-security-gates.test.ts`, `src/lib/__tests__/pr11-terminal-fail-closed.test.tsx`
- **Modify:**
  - `src/lib/protocol-tx/rpc.ts`
  - `src/app/api/jupiter-simulate/route.ts`
  - `src/app/api/jupiter-swap/route.ts`
  - `src/app/api/solana-wallet/route.ts`
  - `src/app/api/terminal/compare/route.ts`
  - `src/app/api/terminal/pool-full/route.ts`
  - `src/app/api/terminal/cross-intel/route.ts`
  - `src/app/api/pools/route.ts`
  - `src/app/api/protocol-simulate/route.ts`
  - `src/app/api/solana-intel/route.ts`
  - `src/lib/coingecko.ts`
  - `src/lib/strategy-ir/execution-availability.ts`
  - `src/lib/strategy-ir/recompile.ts`
  - `src/lib/genui/element-patch.ts`
  - `src/lib/genui-engine.ts` (`GenUiStrategySourceSchema`)
  - `src/components/terminal/TerminalRightStats.tsx`
  - `src/panels/execution/ExecutionFlowPanel.tsx`
  - `src/components/workbench/AccountModePopover.tsx`
  - `src/components/workbench/DaNeonWorkbench.tsx`
  - **Tests to update:** `src/lib/__tests__/element-patch.test.ts`, `src/lib/__tests__/execution-flow.test.ts`, `src/lib/__tests__/execution-steps-ssot.test.ts`, `src/lib/__tests__/boost-ssot-regressions.test.ts`, `src/lib/__tests__/defi-business-logic-audit.test.ts`, `src/lib/__tests__/strategy-runs.test.ts`

**Actionable Steps:**
1. **Shared Error Sanitizer (B1):**
   - Extract the scrubbing logic from `src/lib/protocol-tx/rpc.ts:142-179` (`https?://` → hostname, `wss?://`, `api[-_]?key|token|secret|auth|password`, stack frames, AbortError, 220-char cap) into `src/lib/error-sanitize.ts` with exact signature:
     ```ts
     export function sanitizeUpstreamError(
       raw: unknown,
       fallback = "Upstream request failed",
       timeoutMessage = "Upstream request timed out"
     ): string
     ```
   - In `src/lib/protocol-tx/rpc.ts`, keep `export function sanitizeProtocolTxError(raw: unknown, fallback: string): string` delegating to `sanitizeUpstreamError(raw, fallback, "Solana Mainnet RPC request timed out")` so Solana RPC timeout wording is preserved for RPC callers without leaking `"Solana Mainnet RPC"` copy into CoinGecko/Jupiter routes.
   - Replace `sanitizeUpstreamText`/`sanitizeUpstreamError` in `src/app/api/jupiter-simulate/route.ts:98-121` (and call sites at lines `443, 515-522, 534, 550, 558, 581`) with `sanitizeUpstreamError`.
   - Route raw error returns through `sanitizeUpstreamError` in: `src/app/api/jupiter-swap/route.ts:325, 486`, `src/app/api/solana-wallet/route.ts:159-160`, `src/app/api/terminal/compare/route.ts:696`, `src/app/api/terminal/pool-full/route.ts:655`, `src/app/api/terminal/cross-intel/route.ts:1174`, `src/app/api/pools/route.ts:42`. Add `Cache-Control: no-store` on all error responses in these routes.
2. **Fail-Closed Terminal Live Buy Gate (B2):**
   - In `src/components/terminal/TerminalRightStats.tsx:764-788`:
     - Update `intelPendingForBuy` (`L764-765`) to exempt `USDC_MINT` alongside `SOL_MINT` (`baseMint !== SOL_MINT && baseMint !== USDC_MINT`).
     - For live Mainnet buys (`swapMode === "real" && isBuySide && baseMint !== SOL_MINT && baseMint !== USDC_MINT`), set `liveBlock` to a localized fail-closed blocking message whenever `intelQuery.isError`, `!solanaIntel`, or `solanaIntel.onChain?.ok !== true` (matching the server-side `SOL_MINT`/`USDC_MINT` exemption in `src/app/api/jupiter-swap/route.ts:365`).
3. **Fail-Closed `solana-audit` & Strict Zod Validation in `/api/protocol-simulate` (B3):**
   - In `src/app/api/protocol-simulate/route.ts:73-89` (`ProtocolSimulateRouteRequestSchema`):
     - Allow `amountUsd: z.coerce.number().finite().min(0).max(10_000_000).optional().default(1000)` and update the `.refine(...)` (`L85-89`) to permit `p.protocol === "solana-audit" && p.amountUsd >= 0` (while preserving `>= 1` or exact public USDC Kamino repay for all non-audit protocols).
     - Add strict Zod validation for `collateralAmountUi: z.number().finite().positive().max(1_000_000_000).optional()`, `borrowAmountUsd: z.number().finite().positive().max(100_000_000).optional()`, and `borrowOnly: z.boolean().optional()` so `null`/`""`/`false` return HTTP `400` instead of coercing to `0` (`L774-811`).
   - In `src/app/api/protocol-simulate/route.ts:871-990`: when `protocol === "solana-audit"` and `onChain.ok !== true`, do **not** fall back `verifiedProgramId` to `TOKEN_PROGRAM_ID` (`L926-928`) and do **not** emit fabricated `verifiedAccounts`. Return `ok: false`, `verifiedProgramId: null`, `verifiedProgramName: null`, `verifiedAccounts: []`, and an explicit localized error summary stating on-chain mint verification failed.
4. **Fix `$0` Audit Bypass in `ExecutionFlowPanel` (B4):**
   - In `src/panels/execution/ExecutionFlowPanel.tsx:1572-1598` (`simulateSingleStep`) and `L3354-3390` (`executeSingleStep`): add `const isAuditStep = step.protocol === "solana-audit" || step.actionKind === "audit";` and exclude `isAuditStep` from both the `$0` auto-execute fast-path (`L3359`) and the `< $1` minimum-amount rejection (`L1572, L3354`). Audit steps must always call `/api/protocol-simulate`.
5. **Fail-Closed `executionIssue()` + Preserve `strategySource` in `element-patch.ts` (B5 — root gate + root cause fixed together):**
   - In `src/lib/strategy-ir/execution-availability.ts:145`: replace `if (!source) return;` with `if (!source) return spec.walletExecution ? undefined : "legacy";`.
   - In `src/lib/genui-engine.ts:695-711` (`GenUiStrategySourceSchema`): add two optional top-level presentation fields right beside existing `inputLabels` and `scenarioRows`:
     ```ts
     widgetTitles: z.record(z.string().regex(/^\d+$/), z.string().min(1).max(120)).optional(),
     chartRange: z.record(z.string().regex(/^\d+$/), z.object({ xMin: z.number().finite(), xMax: z.number().finite() })).optional(),
     ```
   - In `src/lib/strategy-ir/recompile.ts:61-77` (`preservePresentation`): also reapply `previous.strategySource.widgetTitles` (matching widget index where `"title" in w`) and `previous.strategySource.chartRange` (for `w.type === "chart"`, setting `w.xMin`/`w.xMax` and deleting `w.xMinFormula`/`w.xMaxFormula`), copying both onto `spec.strategySource`.
   - In `src/lib/genui/element-patch.ts`:
     - **Delete `delete normalized.strategySource` at `L498`.** When `source` is present (`Boolean(spec.strategySource)`), persist any changed `inputLabels`, `scenarioRows`, `widgetTitles` (`String(idx)`), and `chartRange` (`String(idx)` → `{ xMin, xMax }`) directly on `source`; if `source` is present and NONE of those 4 tracked presentation fields changed, return `{ applied: false }` (never strip `strategySource`).
     - Enforce the exact v2 (`Boolean(spec.strategySource)`) local patch allowlist in `tryApplyLocalGenUiPatch`: ONLY `inputLabels`, `scenarioRows`, `widgetTitles`, `chartRange`, and the existing typed-IR LP DEX switch (`L880-896`, which already recompiles via `compileStrategyIR`) apply locally at 0ms. On v2 specs, return `{ applied: false }` (escalating to server `/api/whiteboard-plan`) for slider `min`/`max`/`step`/`defaultValue` edits (`L706-771`), `remove column` (`L670`), `rename KPI item` (`L787`), `remove KPI card` (`L795`), `rename execution step` (`L870`), and `rename gauge label` (`L911`).
     - In LP DEX switch (`L893`): preserve `spec.specId` (`if (spec.specId) nextSpec.specId = spec.specId;`) after `preservePresentation(rebuilt.spec, spec)`.
     - In `getQuickCommentSuggestions` (`L253`): replace `"Đổi bước nhảy thành 1"` / `"Set step to 1"` with safe v2 label-rename suggestions (`isVi ? ["Đổi tên thành Vốn đầu tư", "Rút gọn nhãn"] : ["Rename to Capital", "Shorten label"]`, keeping length `>= 2`).
     - Keep `src/lib/genui/localize-spec.ts` untouched (required by `wallet-surgery.ts` EN↔VI toggle).
   - **Required fixture updates in the 6 test files** (because specs without `strategySource` and without `walletExecution` now fail closed to `"legacy"` → `steps: []`):
     - `element-patch.test.ts:138-208`: assert `{ applied: false }` for `"Tăng giới hạn tối đa gấp đôi"` on a v2 `compileStrategyIR` spec; assert `{ applied: true }` with intact `strategySource` + `chartRange` for `"Mở rộng trục X đến ±70%"` and intact `strategySource` + preserved `specId` for `"Đổi sàn DEX sang Raydium"`.
     - `execution-flow.test.ts:162, 248`: replace hand-crafted `makeSpotLpGenUiSpec` and `buildLeverageLpCashflowFallbackSpec` with `compileStrategyIR(...)` fixtures (so both have valid `strategySource` + `executionSteps`; this also removes the only test import of `buildLeverageLpCashflowFallbackSpec` ahead of PR 3.1).
     - `execution-steps-ssot.test.ts`: attach valid `strategySource` (matching `executionBinding(spec)` & `matchesCapturedMarket(spec, pool)`, or compile via `compileStrategyIR`) to `makeSpotLpPaxgSpec` and `makeJupNvdaxUsdcSpec` so SSOT `executionSteps` precedence is verified on valid v2 specs.
     - `boost-ssot-regressions.test.ts:435, 725`: build `specA`/`specB` (`L435`) from `compileStrategyIR` (cloning with distinct `specId`) and attach matching `strategySource` (with `executionBinding(normalized)`) to `badLpSpec` (`L725`).
     - `defi-business-logic-audit.test.ts:515`: replace hand-crafted `paxgSpec` with `compileStrategyIR` for 80% PAXG / 20% USDC.
     - `strategy-runs.test.ts:78`: replace hand-crafted `asymmetricLpSpec` with `compileStrategyIR` for CLMM LP SOL/USDC `±30%`, `$7,500`, `90d`.
6. **Wallet Fetch Race, Resurrection Fix & `replayDialog` Guard (B6):**
   - In `src/components/workbench/AccountModePopover.tsx:303-374`: add an `AbortController` ref (`portfolioAbortRef`) and monotonic `portfolioSeqRef` incremented on every `fetchWalletPortfolio` call AND on `handleDisconnect` / `handleConnectWallet`. Pass `signal` to `fetch`, abort prior in-flight fetches, and discard responses if `seq !== portfolioSeqRef.current` or `signal.aborted`.
   - In `src/components/workbench/DaNeonWorkbench.tsx:511-548`: attach an `AbortController` to the mount-time watch-wallet restore effect, abort it on unmount or whenever `wallet` changes/disconnects, verify `portfolio.address === cleanAddr`, and never resurrect a wallet if the stored watch address was cleared while the fetch was in flight.
   - Also at `src/components/workbench/DaNeonWorkbench.tsx:2405`: guard `replayDialog.current?.showModal()` with `const dlg = replayDialog.current; if (dlg && !dlg.open) dlg.showModal();`.
7. **Eliminate `/api/solana-intel` Cross-User Cache Poisoning (B7):**
   - Keep `TokenSafetyIntel.symbol: string` unchanged in `src/lib/types.ts:62`.
   - In `src/lib/coingecko.ts:858-920, 994-1025` (`fetchTokenSafetyAndTrades`): type `tokenIntelCache` entries as `CacheEntry<TokenSafetyIntel> & { verifiedSymbol: string | null }`. Compute `detectTokenImpersonation` and verdict strictly from `verifiedAttrSymbol ?? ""` (never caller `fallbackSymbol`), store `symbol: verifiedAttrSymbol ?? ""` and `verifiedSymbol: verifiedAttrSymbol` in `tokenIntelCache`, and return a fresh shallow copy `{ ...entry.data, symbol: entry.verifiedSymbol || fallbackSymbol || "" }`.
   - In `src/app/api/solana-intel/route.ts:34, 37-57`: pass `""` (not caller `?symbol=`) into `fetchTokenSafetyAndTrades(mint, pool, "")` so `evaluateUnifiedSolanaRisk(onChain, coingecko)` only ever evaluates provider-verified symbols; apply caller `symbol` only to the display field `{ ...coingecko, symbol: coingecko.symbol || symbol }` in the JSON response, and add `Cache-Control: no-store` on both HTTP `400` responses (`L37-46`).

**Test Plan:**
- `pr11-security-gates.test.ts`:
  - `sanitizeUpstreamError` strips `https://mainnet.helius-rpc.com/?api-key=SECRET_123` → `mainnet.helius-rpc.com`, scrubs `token=`/`secret=`, and uses `timeoutMessage` (not `"Solana Mainnet RPC"`) for non-RPC callers.
  - `/api/jupiter-simulate` 502 error response never contains `api-key` or query strings from `SOLANA_RPC_URL`.
  - `/api/protocol-simulate` with `protocol: "solana-audit"`, `amountUsd: 0`, and mocked `onChain.ok: false` returns `ok: false`, `verifiedProgramId: null`, `verifiedProgramName: null`, and `verifiedAccounts: []`; invalid `collateralAmountUi: null` or `""` returns HTTP `400`.
  - `executionIssue()` on a spec with `executionSteps`, no `strategySource`, and no `walletExecution` returns `"legacy"` and `buildExecutionFlowFromGenUi` returns `steps: []`.
  - `tryApplyLocalGenUiPatch` preserves `strategySource` + `chartRange`/`widgetTitles`/`inputLabels`/`scenarioRows` across `recompileStrategySpec` and returns `{ applied: false }` for v2 slider bound mutations.
  - `fetchTokenSafetyAndTrades` called with `fallbackSymbol: "USDC"` for a non-USDC mint when `/info` omits symbol does not poison a subsequent call for the same mint without `fallbackSymbol`, and `/api/solana-intel` never feeds caller `?symbol=USDC` into `evaluateUnifiedSolanaRisk`.
- `pr11-terminal-fail-closed.test.tsx`:
  - `TerminalRightStats` blocks live buy on non-SOL/USDC token when `/api/solana-intel` returns error or `onChain.ok === false`, while still allowing USDC→SOL buys.
  - `ExecutionFlowPanel` audit step with `amountUsd === 0` calls `/api/protocol-simulate` instead of auto-marking `"executed"`.

**Verification Gate:** `pnpm test && pnpm run typecheck && pnpm lint && pnpm build`

---

### PR 1.2 — SSE Stability, Store Hydration Deadlock, Confirm/Symbol/Budget & Web Lock Fixes

**Goal:** Eliminate both Node.js process crash paths (B8), the 5-min SSE reconnect storm (B11), blocked-`localStorage` app deadlock (B9), `jupiter-swap` 5-min negative-cache DoS (B14), `solana-confirm` `"expired"` downgrade (B15), CoinGecko mid-month budget lock, and unlocked `saveRealRunHistory` race.

**File Boundary:**
- **Create:** `src/lib/__tests__/pr12-stability.test.ts`
- **Modify:**
  - `src/lib/live-candles/series.ts`
  - `src/lib/live-candles/hub.ts`
  - `src/app/api/terminal/candles/live/route.ts`
  - `src/components/terminal/chart/usePoolCandles.ts`
  - `src/store/workbenchStore.ts`
  - `src/lib/paper-wallet.ts`
  - `src/lib/solana-onchain.ts`
  - `src/app/api/solana-confirm/route.ts`
  - `src/app/api/jupiter-swap/route.ts`
  - `src/app/api/jupiter-quote/route.ts`
  - `src/lib/coingecko-budget.ts`
  - `src/lib/live-tick-hub.ts`
  - `src/components/terminal/right-panel/useExitQuote.ts`
  - `src/components/terminal/right-panel/useSwapExecution.ts`
  - `src/components/terminal/TerminalRightStats.tsx`
  - `src/components/workbench/usePendingSwaps.ts`
  - **Tests to update:** `src/lib/__tests__/live-candles.test.ts`, `src/lib/__tests__/coingecko-budget.test.ts`, `src/lib/__tests__/swap-recovery.test.ts`

**Actionable Steps:**
1. **Fix SSE Crash, Viewer Leak & 5-Min Lease Handling (B8, B11):**
   - `src/lib/live-candles/series.ts:11-15`: extend `CandleEvent` union with `{ type: "lease-end" }`.
   - `src/lib/live-candles/hub.ts:61-153`:
     - Add `let disposed = false;` inside `start()`; check `if (disposed || !feed.viewers.size) return;` after every `await` (`L85`, `L111`) and at the top of `fallback()`.
     - Wrap `heartbeat` callback (`L106-113`) in `try/catch` calling `fallback("unavailable")` on unexpected throw; `.unref?.()` both `flush` and `heartbeat` intervals.
     - Guard both `socket.send(...)` calls (`L137`, `L140`) with `if (socket.readyState !== WebSocket.OPEN) return fallback("unavailable");` wrapped in `try/catch` plus error callback `err => { if (err) fallback("unavailable"); }`.
     - Add public `shutdown(): void` on `CandleHub`: snapshot `[...this.feeds.values()]` and `[...feed.viewers]` **before** notifying viewers (preventing re-entrant `leave()` mutation mid-iteration), send `{ type: "snapshot", reason: "unavailable" }` to each viewer inside `try/catch`, close every feed's timers & WebSocket, clear `this.feeds` and `this.clients`, and reset `this.viewers = 0`.
   - `src/app/api/terminal/candles/live/route.ts:40-67`:
     - Track `let closed = false; let unsub: (() => void) | null = null;`.
     - Wrap `controller.enqueue` and `controller.close()` inside `try/catch` (calling `cleanup()` on any enqueue failure so `lease` timer is cleared immediately).
     - After `const leave = candleHub().watch(...)`, immediately check `if (closed) { leave(); } else { unsub = leave; }` to eliminate the synchronous `watch()` callback leak.
     - On 5-minute `lease` timeout, enqueue `{ type: "lease-end" }` before calling `close()`, and call `lease.unref?.()`.
   - `src/components/terminal/chart/usePoolCandles.ts:48-100`:
     - Reset `delay = 2_000` on `"subscribed"` and `"heartbeat"` as well as `"candles"`.
     - Handle `"lease-end"` cleanly without flashing `"unavailable"` status: disconnect and reconnect with random jitter `250 + Math.floor(Math.random() * 1250)` ms. Add ±25% jitter to retry backoff timers; do not double `delay` when fixed `"budget"` (300s) or `"capacity"` (60s) waits are used.
2. **Fix Blocked `localStorage` Hydration Deadlock & Demo Persistence Bugs (B9):**
   - `src/store/workbenchStore.ts:622-628`: inside `if (!storage)`, check `if (typeof window === "undefined") return;` (keep SSR `hydrated: false`), and in the browser call `set({ ...loadDemoSnapshot(null), hydrated: true })` (preserving `paperWallet.readOnly: true`, `usdcBalance: 0` while unblocking client effects).
   - `src/lib/paper-wallet.ts:336-340` & `src/store/workbenchStore.ts:369-380, 417-441`: export `export type DemoSaveOutcome = "saved" | "noop" | "conflict";` and change `savePaperWallet` to return `Promise<DemoSaveOutcome>` (`"saved"` on write, `"noop"` when `mutate` returns `null` or `current?.()` returns `false`, `"conflict"` on storage/CAS failure). Keep store actions returning `Promise<boolean>`: map `"saved"` → `true`, `"noop"` → `false` **without** setting `paperWalletUnsaved: true`, and `"conflict"` → `false` with `paperWalletUnsaved: true`.
   - `src/lib/paper-wallet.ts:364-381` (`saveRealRunHistory`): make `saveRealRunHistory` unconditionally `async`, returning `Promise<StrategyRunRecord[] | null>`, accepting optional `current?: () => boolean`. When `!observed?.combined`, wrap the read-modify-write inside `serializeDemoWrite` (Web Lock) and re-check `current?.()` inside the lock before writing. Update its sole caller `src/store/workbenchStore.ts:391-398` (`editRuns`, already `async`) to `await saveRealRunHistory(paperWallet, updated, () => ...)` and honor the `current` guard.
3. **Fix `solana-confirm` `"expired"` Downgrade, `jupiter-swap` Negative Cache DoS & `MissingMintDecimals` Split (B14, B15):**
   - `src/app/api/solana-confirm/route.ts:171-218`: change line `211` so a verified `status: "expired"` result (where `currentBlockHeight > lastValidBlockHeight` on an earlier RPC) is **never** overwritten by a fallback RPC whose `currentBlockHeight === null`. Also validate `messageHash`: if `messageHash` is provided without valid `wallet`/`inputMint`/`outputMint`, return HTTP `400` instead of silently skipping digest verification (`L241-259`). Wrap `res.json()` calls in `.catch(() => null)`.
   - `src/app/api/jupiter-swap/route.ts:149-198`: if CoinGecko Pro returns HTTP 200 with missing/blank `attributes.symbol` (or `attributes.address !== mint`), `continue` to the GeckoTerminal fallback instead of caching `null` immediately. Only cache `null` for **15 seconds** (not 5 minutes) after *all* endpoints fail to return a verified symbol. Wrap `res.json()` calls in `.catch(() => null)`.
   - `src/lib/solana-onchain.ts:585-587, 823-834`: add `readonly reason: "unavailable" | "mismatch"` constructor param to `MissingMintDecimals` (default `"unavailable"`) and throw `new MissingMintDecimals("mismatch")` on caller hint mismatch at `L833`.
   - `src/app/api/jupiter-quote/route.ts:44-135`: add `Cache-Control: no-store` to all responses; map `MissingMintDecimals` with `err.reason === "mismatch"` → HTTP `400` and `"unavailable"` → HTTP `503`; add top-level `try/catch` returning sanitized `502`.
4. **Fix CoinGecko Mid-Month Billing Reset Lock:**
   - `src/lib/coingecko-budget.ts:51-91`: track `private lastObservedUsed: number | null = null;` and `private lastObservedLimit: number | null = null;` from `/api/v3/key` (`current_total_monthly_calls` and `monthly_call_credit`).
   - Clear `carried` (allowing balance restoration) **only** when `month !== this.month`, `used < this.lastObservedUsed` (billing anniversary reset), or `limit > this.lastObservedLimit` (plan upgrade) — preserving `Math.min(carried, allowance)` within the same cycle so lagging usage reports never refund burst calls.
   - Replace permanent short-circuit at `L84` with a slow recovery probe every `15 * 60_000` ms when `balance < REST_COST`.
5. **Fix Live Tick Crash-Freeze & Terminal Swap UX Races:**
   - `src/lib/live-tick-hub.ts:163-171`: add `private pendingOutliers = new Map<string, { priceUsd: number; count: number }>()` (bounded via `setBoundedMap`). Accept `> 60%` non-Jupiter price moves when `Date.now() - prev.updatedAt > 60_000` OR on the 2nd consecutive tick within `Math.abs(priceUsd - cand.priceUsd) / cand.priceUsd <= 0.15`; clear `pendingOutliers.delete(mint)` on any accepted or Jupiter tick.
   - `src/components/terminal/TerminalRightStats.tsx` & `src/components/terminal/right-panel/useSwapExecution.ts`: lift `const [swapSigning, setSwapSigning] = useState(false); const [paperExecuting, setPaperExecuting] = useState(false);` above `L460` in `TerminalRightStats.tsx` and pass `{ swapSigning, setSwapSigning, paperExecuting, setPaperExecuting }` into `useSwapExecution` (removing duplicate `useState` inside `useSwapExecution.ts`) so both `parsedSellAmount` and `useExitQuote` can safely read `swapSigning || paperExecuting` without violating React hook declaration order.
   - `src/components/terminal/TerminalRightStats.tsx:460-465`: maintain `frozenSellAmountRef`, updating it when `!(swapSigning || paperExecuting)` and returning `frozenSellAmountRef.current` for `parsedSellAmount` while `swapSigning || paperExecuting` is true so USD-denominated sells don't abort mid-flight on tick updates.
   - `src/components/terminal/right-panel/useExitQuote.ts:23-29` & `TerminalRightStats.tsx:770-772`: add optional `paused?: boolean` parameter to `useExitQuote` (passed `swapSigning || paperExecuting` from `TerminalRightStats`); when `paused === true`, pass `staleTime: Infinity` and `refetchInterval: false` to `useQuery` and return the last non-null `ExitQuote` instead of dropping to `null` on `result.isStale` so live buys never self-abort at `t = 20s`.
   - `src/components/terminal/right-panel/useSwapExecution.ts:268-283` & `TerminalRightStats.tsx:279`: include `tradingMode` and `walletAddress` in `quoteScopeKey` so `swapStatus` never leaks across Real↔Demo or wallet switches.
   - `src/components/workbench/usePendingSwaps.ts:9-49`: replace the impure `Date.now()` Zustand selector with a pure boolean selector `useWorkbenchStore(s => s.liveTrades.some(t => t.status === "submitted"))` (preventing React 19 `useSyncExternalStore` render loops); compute the 24h cutoff inside the `useEffect`/interval callback, stop the timer when no trade needs reconciliation, and keep reconciling real on-chain submitted swaps even if the user temporarily switches to Demo mode.

**Test Plan (`pr12-stability.test.ts` + updates to `live-candles.test.ts`, `coingecko-budget.test.ts`, `swap-recovery.test.ts`):**
- SSE `lease-end` fires cleanly with zero uncaught exceptions when stream already closed; sync `watch()` close does not leak viewer slot; `hub.ts` closed socket during handshake does not throw; `usePoolCandles` resets `delay` on `"heartbeat"`.
- `hydrateFromStorage()` in browser with `storage = null` sets `hydrated: true`, `paperWallet.readOnly: true`, `usdcBalance: 0`; during SSR (`window === undefined`) keeps `hydrated: false`.
- `solana-confirm` keeps `"expired"` when RPC #1 confirms expiry and RPC #2 fails `getBlockHeight`.
- `jupiter-swap` tries GeckoTerminal fallback when CoinGecko Pro returns blank symbol.
- `CoinGeckoBudget` restores credits when `current_total_monthly_calls` drops mid-month, while still refusing refunds when `used` stays flat/lagging.

**Verification Gate:** `pnpm test && pnpm run typecheck && pnpm lint && pnpm build`

---

### PR 1.3 — Data/Cache Integrity, Asset Registry SSOT, Number Parsing, Portfolio Fix & Truthful `README.md`

**Goal:** Fix cross-asset corruption (B12), `tick` cache poisoning (B13), 10×/1000× number parsing + `USDY`/`EURC` asset drift (B16), `compare`/`cross-intel` cache-key busting (B17), `swap-prefill` 1-bip failure, `PortfolioPanel` CLMM NFT bug, `computePipelineTotalUsdcRequired` drift, and all 12 verified `README.md` discrepancies.

**File Boundary:**
- **Create:** `src/lib/__tests__/pr13-integrity-ssot.test.ts`
- **Modify:**
  - `src/lib/solana-assets.ts`
  - `src/lib/format.ts`
  - `src/lib/wallet-ledger.ts`
  - `src/lib/portfolio-analytics.ts`
  - `src/lib/execution-flow.ts`
  - `src/lib/execution-graph.ts`
  - `src/lib/execution-step-delta.ts`
  - `src/lib/genui-engine.ts`
  - `src/lib/genui/tools.ts`
  - `src/lib/protocol-tx/rpc.ts`
  - `src/lib/solana-wallet-surgery.ts`
  - `src/lib/strategy-ir/assets.ts`
  - `src/terminal/swap-prefill.ts`
  - `src/app/api/terminal/cross-intel/route.ts`
  - `src/app/api/terminal/tick/route.ts`
  - `src/app/api/terminal/compare/route.ts`
  - `src/app/api/terminal/markets/route.ts`
  - `src/app/api/terminal/trades-holders/route.ts`
  - `src/app/api/terminal/pool-full/route.ts`
  - `src/app/api/solana-wallet/route.ts`
  - `src/panels/PanelRenderer.tsx`
  - `src/panels/whale/WhalePanel.tsx`
  - `src/panels/portfolio/PortfolioPanel.tsx`
  - `src/components/genui/BreakingPointPanel.tsx`
  - `src/components/genui/DynamicGenUiRenderer.tsx`
  - `src/components/genui/StrategyInsights.tsx`
  - `src/components/terminal/right-panel/OrderSizeComparison.tsx`
  - `src/components/workbench/ExitReplay.tsx`
  - `src/lib/orders-csv.ts`
  - `README.md`
  - **Tests to update:** `src/lib/__tests__/portfolio-analytics.test.ts`, `src/lib/__tests__/execution-steps-ssot.test.ts`

**Actionable Steps:**
1. **Fix Cross-Asset Corruption in `cross-intel` + `WhalePanel` + `PanelRenderer` (B12):**
   - `src/panels/PanelRenderer.tsx:150-160`: pass `poolAddress` and `mint` from `resolvedPool` to `WhalePanel` **only** when `!node.whaleConfig?.symbol || node.whaleConfig.symbol.toUpperCase() === resolvedPool.baseSymbol.toUpperCase()`.
   - `src/panels/whale/WhalePanel.tsx:581-593, 647-653`: do not fall back to `fallbackPool?.address`/`fallbackPool?.baseMint` when an explicit `symbol` prop differs from `fallbackPool.baseSymbol`.
   - `src/app/api/terminal/cross-intel/route.ts:788-992, 1145-1177`:
     - Key pre-resolution `inFlight` and lookup at `L1145` strictly as `poolParam ? "pool:" + poolParam : mintParam ? "mint:" + mintParam : "sym:" + symbolParam.toUpperCase()` (explicitly ignoring `symbolParam` whenever `poolParam` or `mintParam` is present so arbitrary 24-char `symbol` strings cannot bust cache). If both `poolParam` and `mintParam` are supplied and resolve to conflicting assets, throw a typed `CrossIntelBadRequestError` mapped to HTTP `400` + `Cache-Control: no-store`.
     - When `!poolAddress && mintParam`: resolve pool strictly by `mintParam` (matching `baseMint === mintParam`, never silently resolving SOL/USDC!). Throw a typed `CrossIntelNotFoundError` caught specifically before the `502` fallback in `GET` (`L1173-1177`) to return HTTP `404` + `Cache-Control: no-store` whenever no verified pool exists for `mintParam` or `symbolParam` (remove hardcoded Orca SOL/USDC fallback at `L803-807`).
     - Verify `tokenAttr.address === baseMint` before using `initialTokenInfoRes` (`L875-876`); discard mismatched token info.
     - Move `fetchCoinDetail(coingeckoCoinId)` **after** backfilling `coingeckoCoinId` from `tokenAttr.coingecko_coin_id` (`L932-969`).
     - Reject caching degraded all-zero/empty `source: "fallback"` responses (`L1059-1092, 1161-1170`) and return `Cache-Control: no-store`. For valid non-fallback results, cache under both the lookup key and canonical `${res.poolAddress}::${res.baseMint}`.
2. **Fix Global Cache Poisoning in `/api/terminal/tick` (B13):**
   - `src/app/api/terminal/tick/route.ts:242-261, 349-405`:
     - Verify `solanaPoolIdentity` (`json.data.attributes.address === pool`) before trusting any pool payload.
     - **Never** overwrite `mintDecimalsCache` for mints present in `KNOWN_MINT_DECIMALS`, and never accept GeckoTerminal `included[].attributes.decimals` without on-chain RPC verification (`resolveMintDecimals`).
     - Only update `mintToPoolCache` for pools passing hygiene (`!classifyPoolHygiene(pool).suspicious`, `reserveUsd >= 50_000`) and **never** use `mintToPoolCache` for `USDC_MINT` (return `USDC Peg` directly).
     - When `?pool=<POOL_A>&symbol=BONK` is passed without `mint`, resolve mint from `POOL_A`, not from `symbol`.
3. **Fix `compare`, `markets`, `trades-holders`, `pool-full`, `solana-wallet` Validation Bugs (B17):**
   - `src/app/api/terminal/compare/route.ts:666`: sort deduplicated uppercase symbols before building `cacheKey`; never cache empty `items: []` responses (`L683-692`, return `no-store`); reject 1-char symbols or non-exact fuzzy pool substitution (`L307-349`); add `source: "coingecko-pro" | "geckoterminal-public" | "fallback"` to `MultiCompareResponse`.
   - `src/app/api/terminal/markets/route.ts:250-280, 304-345`: require exact symbol match on `?resolveSymbol=` (reject 1-char queries & `source === "fallback"`), wrap `GET` in `try/catch`, emit `no-store` on fallback/null responses.
   - `src/app/api/terminal/trades-holders/route.ts:214-238, 319-327, 427-436`: guard nullish items (`if (!item || typeof item !== "object") continue`), compute rank strictly as `Number.isSafeInteger(rankVal) && rankVal > 0 ? rankVal : null`, validate array `json.data` freshness/ID, and use `includedById` + pubkey validation in `normalizeRelatedPools`.
   - `src/app/api/terminal/pool-full/route.ts:427-459`: run the `baseMint !== SOL_MINT && (coinId === "solana" | "wrapped-solana")` guard *before* fetching `fetchCoinGeckoCoinOverview`.
   - `src/app/api/solana-wallet/route.ts:48-92, 131-141`: verify `value.owner === SNS_NAME_PROGRAM_ID.toBase58()` on `.sol` PDA resolution; distinguish RPC failure (HTTP `502`/`503`) from non-existent domain (HTTP `404`).
4. **Single Asset Registry SSOT in `src/lib/solana-assets.ts` (B16):**
   - Refactor `src/lib/solana-assets.ts` in place as the **single canonical source** for:
     - `USD_PEGGED_MINTS` & `USD_PEGGED_SYMBOLS`: strictly `$1.00`-parity USD stables (`USDC`, `USDT`, `PYUSD`, `USDS`, `USDG`, `FDUSD`) — **explicitly excluding both `EURC` (Euro) and `USDY` (Ondo yield-bearing token trading >$1.05)**. Wire `isStableMint` and `isStableSymbol` in `execution-flow.ts` (and `execution-step-delta.ts`) to `USD_PEGGED_MINTS` / `USD_PEGGED_SYMBOLS` so `execution-step-metrics.ts:331` never misprices `EURC` at `$1.00`.
     - `NON_USD_FIAT_MINTS`: `EURC`.
     - `STABLE_PORTFOLIO_MINTS`: `USD_PEGGED_MINTS ∪ NON_USD_FIAT_MINTS` — used strictly for portfolio bucket classification in `wallet-ledger.ts` (keep `export const STABLE_MINTS = STABLE_PORTFOLIO_MINTS;` re-exported for callers/tests), `portfolio-analytics.ts`, and `solana-wallet-surgery.ts`. Classify `USDY` consistently as `"rwa"` by both mint AND symbol across `wallet-ledger.ts` and `portfolio-analytics.ts`.
     - `GOLD_RWA_MINTS` (both Token-2022 and Wormhole PAXG mints), `EQUITY_RWA_MINTS`, `NATIVE_SOLANA_LST_MINTS` (all 6 LSTs + `LST_TO_UNDERLYING_MAP`), and `KNOWN_SYMBOL_MINTS` synced with `CANONICAL_SOLANA_MINTS` and `KNOWN_MINT_DECIMALS` (adding missing `USDG`, `EURC`, `FDUSD`, `USDY`, `GOOGLX`, `MSTRX`, `KMNO`, `DRIFT`, `RENDER`, `POPCAT`, `MEW` to `CANONICAL_SOLANA_MINTS`, and locking primary mints for dual-mint assets in `KNOWN_SYMBOL_MINTS`: `PAXG` → Token-2022 `5GgRAEmv8ZxF2PR5hY72Qs5x1bnQ6UK2RbTPoqJ3wSwW`, `WBTC` → Wormhole `3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh`).
     - In `src/lib/strategy-ir/assets.ts`: keep `"USD"` alias in `STABLE_ASSET_SYMBOLS` alongside `USD_PEGGED_SYMBOLS` while removing `"USDY"` from USD-pegged stables.
   - Replace duplicated local stablecoin/mint/RWA/LST tables in `wallet-ledger.ts`, `portfolio-analytics.ts`, `execution-flow.ts`, `execution-graph.ts`, `execution-step-delta.ts`, `genui-engine.ts`, `genui/tools.ts`, `protocol-tx/rpc.ts`, `solana-wallet-surgery.ts`, and `strategy-ir/assets.ts` with imports from `src/lib/solana-assets.ts`.
   - Make `computePipelineTotalUsdcRequired` (`src/lib/execution-flow.ts:3160-3206`) compute strictly from the same `Decimal` step-funding classifier as `computePipelineDemoFundingCheck` (stopping wallet-funded non-USDC steps like `Stake 10 SOL` from being counted as USDC required).
5. **Fix Locale-Safe Number Parsing, `swap-prefill`, `PortfolioPanel` CLMM NFT & Minor UI/CSV Bugs (B16):**
   - In `src/lib/format.ts`, export:
     ```ts
     export function parseLocaleNumber(
       raw: string,
       locale: "vi" | "en",
       opts?: { allowNegative?: boolean }
     ): number | null
     ```
     Exact rules: trim + strip spaces and currency symbols (`$`, `₫`); reject leading `-` unless `opts?.allowNegative === true`; if string matches `/^-?\d{1,3}(,\d{3})+(\.\d+)?$/` → strip `,` (`"1,000"` → `1000`, `"-1,000.5"` → `-1000.5`); else if string has a single `,` and no `.` and matches either `/^-?\d+,\d{1,2}$/` or (`locale === "vi"` && `/^-?\d+,\d+$/`) → replace `,` with `.` (`"1,5"` → `1.5`, `"0,125"` in `"vi"` → `0.125`, `"-1,5"` with `allowNegative` → `-1.5`); parse via `Number(...)` and return `Number.isFinite(n) ? n : null`. Wire both `src/components/genui/BreakingPointPanel.tsx:78` and `src/components/genui/DynamicGenUiRenderer.tsx:658-664` to `parseLocaleNumber`.
   - `src/terminal/swap-prefill.ts:21-24`: allow `|quotePriceUsd - 1| <= 0.005` (50 bps peg band) instead of strict `!== 1`, divide `amountUsd` by `quotePriceUsd` in `Decimal` (`ROUND_DOWN`, 6 dp), and re-verify `1 <= amountUsdc <= 1_000_000`.
   - `src/panels/portfolio/PortfolioPanel.tsx:1155-1160, 1913-1926`: subtract recognized CLMM LP receipt NFT mints (already excluded by `walletLedger`) when calculating `omittedHoldings` and `unvaluedRows` so live wallets with CLMM positions are not falsely marked `"Partial / Incomplete"`.
   - `src/components/workbench/ExitReplay.tsx:41-43, 58`, `src/components/genui/StrategyInsights.tsx:54-58`, and `src/components/terminal/right-panel/OrderSizeComparison.tsx:144`: guard `showModal()` with `if (node && !node.open) node.showModal()`.
   - `src/lib/orders-csv.ts:6-9`: apply `escapeCell` to CSV headers as well and neutralize leading `\t`/`\r`.
6. **Update [`README.md`](../../README.md) (Documenting ONLY Behavior Live as of PR 1.3; PR 2.1/2.2/3.1 Update Their Own Additions):**
   - **Blocker 1 (`L97-101`):** Fix `/trending_pools` → `/networks/solana/trending_pools`.
   - **Blocker 2 (`L87`):** Document exact `COINGECKO_API_TIER` behavior: `auto` routes any key to Pro (`/api/v3/onchain` with `x-cg-pro-api-key`, never auto-detecting Demo keys); `demo` sends `x-cg-demo-api-key` only on wallet batch USD pricing while onchain endpoints remain unauthenticated public GeckoTerminal.
   - **Blocker 3 (`L14`):** Fix replay walkthrough step 2: the dialog opens with **+ TVL cap** already active (`0/3 · 50 USDC fits on cost but exceeds the TVL cap`); instruct switching from **+ TVL cap** to **Cost only** and back.
   - **Blocker 4 (`L93, L248`):** Document that `TRUST_PROXY_PLATFORM` auto-enables on `VERCEL=1`, `FLY_APP_NAME`, `K_SERVICE`, `RENDER`, `RAILWAY_ENVIRONMENT`, accepts opt-out values `"none"`/`"false"`/`"off"`, and requires explicit `TRUST_PROXY_PLATFORM=proxy` on single-node VPS behind Nginx/Caddy/Traefik.
   - **Major 5 (`L91`):** Document DeepSeek defaults (`https://api.deepseek.com/v1`, `deepseek-chat`), forced thinking-disabled behavior on `deepseek.com`, `thinking: { type: "disabled" }` field, 18s timeout, 2-attempt cap, and 16,000-char cap.
   - **Major 6 (`L109, L121, L136-139`):** Document exact hard blocking gates on live Jupiter buys (UI blocks on missing exit quote, exit impact `>= 10%`, `danger`, or failed RPC intel; server blocks `riskOverrideConfirmed`, `jitoMev`, impact `>= 10%`, missing RPC/symbol intel, forces `asLegacyTransaction=true`, zero ALTs, and aborts on quote drift).
   - **Major 7 (`L113`):** Document current live candle SSE limits (`MAX_STREAMS=4`, `MAX_VIEWERS=96`, `MAX_PER_IP=8`, Pro-only, `sec-fetch-site: same-origin`, 5-min lease with jittered reconnect; `MAX_STREAMS_PER_IP` will be added in PR 2.1).
   - **Major 8 (`L153`):** Document that 4-hour candle fallback is capped at 15 days (`90 * 4h`).
   - **Major 9 (`L107, L143, L209`):** Document wallet snapshot caps (30 mints priced, 12 unknown token metadata, 100 holdings slice, 24 NFT / 3.5s DeFi scan timeout, and unconditional read-only lock for wallets with active Kamino/CLMM positions).
   - **Major 10 (`L88, L115`):** Format default as `3000` (no comma) and warn that non-digit values fail closed to `0`; note `0.1` credit/WS frame, per-key caps, and 60s probe cooldown.
   - **Major 11 (`L119`):** Accurately note current scope of `coingecko.ts` `Retry-After` handling (expanded to all terminal routes in PR 2.1).
   - **Major 12 (`L175`):** Document BisonFi single-market address (`8FnX3xo...`), unpublished byte offsets (`120..248`), and negative-cache window.
   - **Single-Node Operational Section:** Add explicit **Single-Node Deployment Only** notice, restart semantics (in-memory sessions/undo clear on restart), and tested Nginx reverse-proxy snippet (`proxy_set_header X-Forwarded-For $remote_addr;`, `proxy_buffering off;`, `proxy_read_timeout 360s;` for `/api/terminal/candles/live` and `65s` for `/api/whiteboard-plan`, TLS/HSTS termination at proxy).

**Test Plan (`pr13-integrity-ssot.test.ts` + updates to `portfolio-analytics.test.ts`, `execution-steps-ssot.test.ts`):**
- `USDY` classifies identically as `"rwa"` with and without mint; `EURC` and `USDY` are absent from `USD_PEGGED_MINTS`; `isStableMint(EURC_MINT)` is `false` (never priced at `$1.00`).
- `computePipelineTotalUsdcRequired` returns `0` USDC for wallet-funded `Stake 10 SOL`.
- `cross-intel` `?mint=<NON_SOL>` returns `404` when no verified pool exists (never SOL candles/whales); `PanelRenderer` + `WhalePanel` for `/whale $WIF` pass `WIF` without SOL's pool/mint.
- `tick` ignores untrusted pool decimals for `KNOWN_MINT_DECIMALS` and never poisons `mintToPoolCache` for `USDC_MINT`.
- `compare` produces identical cache key for `SOL,JUP` and `JUP,SOL` and never caches `items: []`.
- `parseLocaleNumber` handles `"1,000"` → `1000`, `"1,000.50"` → `1000.5`, `"1,5"` → `1.5`, `"0,125"` (`"vi"`) → `0.125`, `"-1,5"` (`allowNegative: true`) → `-1.5`.
- `prepareUsdcBuy` succeeds at `quotePriceUsd: 0.9999` (dividing accurately in `Decimal`) and rejects depeg `0.98`.

**Verification Gate:** `pnpm test && pnpm run typecheck && pnpm lint && pnpm build`

---

### PR 2.1 — Single-Node `globalThis` State, Session/SSE/LLM DoS Guards & Gateway Unification

**Goal:** Anchor critical cross-route singletons on `globalThis`, eliminate session fixation & single-IP DoS (B10), prevent single-container OOM/LLM spend blowup, and route bypassing CoinGecko/RPC calls through shared guards.

**File Boundary:**
- **Create:** `src/lib/server-state.ts`, `src/lib/rpc-backoff.ts`, `src/lib/llm-budget.ts`, `src/lib/concurrency-limit.ts`, `src/lib/__tests__/pr21-single-node-guards.test.ts`
- **Modify:**
  - `src/lib/rate-limit.ts`
  - `src/lib/coingecko.ts`
  - `src/lib/coingecko-budget.ts`
  - `src/lib/harness/session-store.ts`
  - `src/lib/harness/strategy-context.ts`
  - `src/lib/live-candles/hub.ts`
  - `src/lib/market-risk/mint-rpc.ts`
  - `src/lib/protocol-tx/rpc.ts`
  - `src/lib/strategy-ir/llm-translator.ts`
  - `src/lib/agent-genui.ts`
  - `src/app/api/whiteboard-plan/route.ts`
  - `src/app/api/terminal/compare/route.ts`
  - `src/app/api/terminal/cross-intel/route.ts`
  - `src/app/api/terminal/markets/route.ts`
  - `src/app/api/terminal/pool-full/route.ts`
  - `src/app/api/terminal/trades-holders/route.ts`
  - `src/app/api/terminal/tick/route.ts`
  - `src/app/api/protocol-simulate/route.ts`
  - `src/app/api/solana-wallet/route.ts`
  - `README.md`

**Actionable Steps:**
1. **Anchor 4 Cross-Route Singletons on `globalThis`:**
   - Create `src/lib/server-state.ts` exporting `globalSingleton<T>(key: string, init: () => T): T` and `raceWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T>` (rejecting with an `AbortError` when `signal` aborts while letting `promise` settle cleanly without unhandled rejection so shared `inFlight*` promises are never aborted).
   - Anchor strictly the 4 stores whose Next.js bundle split breaks invariants:
     1. `src/lib/rate-limit.ts`: wrap `{ buckets, checksSincePrune, warnedMissingProxyTrust, warnedVercel }` inside ONE `globalSingleton("rateLimit", ...)` state object so `resetRateLimitStore()` mutates the shared object cleanly (no module-level `let` primitives).
     2. `src/lib/coingecko.ts`: wrap `{ poolCache, ohlcvCache, tokenIntelCache, poolSnapshots, retryAfter, pendingMarketReads, recentReads }` inside `globalSingleton("coingecko", ...)`.
     3. `src/lib/harness/session-store.ts`: anchor `sessionMap` and `clientScopeStorage` (`AsyncLocalStorage`) via `globalSingleton`.
     4. `src/lib/harness/strategy-context.ts`: anchor `sessions` (`WeakMap`) via `globalSingleton`.
2. **Fix Session Fixation & Validation Ordering (B10):**
   - `src/lib/harness/session-store.ts:7, 170`:
     - Raise `MAX_SESSIONS_PER_CLIENT` from `8` to `32` (for shared NAT offices).
     - Stop adopting unknown caller-supplied `sessionId`s: only look up `cleanId` if it already exists in `sessionMap` under `scopeKey`; otherwise **always generate a fresh 128-bit `generateSessionId()` server-side**.
   - `src/app/api/whiteboard-plan/route.ts:522-566`: move `currentGraph`, `walletAddress`, and `pinnedTarget` validation **before** calling `getOrCreateSession(...)` so invalid 400 requests cannot allocate or evict sessions. Log unexpected server errors and return HTTP `500` (not `400` at `L693`). Emit a periodic `{"type":"keepalive"}` NDJSON line every `15_000` ms (`.unref?.()`) during long turns and clear the timer in both `start`'s `finally` and `cancel()`.
   - `src/lib/rate-limit.ts:326-336`: keep the existing one-time `TRUST_PROXY_PLATFORM` production warning (anchored on the `globalSingleton` state object) and add a separate one-time `console.warn` when `NODE_ENV === "production" && process.env.VERCEL === "1"`.
3. **Per-IP Stream Cap, Global Concurrency Semaphore & LLM Daily Cap:**
   - `src/lib/live-candles/hub.ts`: enforce `MAX_STREAMS_PER_IP = 2` (env-overridable via `LIVE_CANDLES_MAX_STREAMS_PER_IP`) using exact per-IP stream viewer counts (`Map<string, Map<string, number>>`, `ip → feedKey → viewerCount`) so leaving a shared feed decrements accurately; also clear this map inside `shutdown()`.
   - Create `src/lib/concurrency-limit.ts` (`globalSingleton`-backed semaphore) exporting `acquireConcurrencySlot(key: "whiteboard-plan" | "compare" | "protocol-simulate", max: number): (() => void) | null` where the returned `release` callback is idempotent. Enforce global in-flight caps (`whiteboard-plan`: max 12, `compare`: max 6, `protocol-simulate`: max 10) returning HTTP `503` + `Retry-After: 5` on overflow. **Critical for `/api/whiteboard-plan/route.ts`:** hold the acquired slot across the entire `ReadableStream` lifetime and invoke `release()` inside BOTH `start`'s `finally` AND `cancel()` (never inside `POST()`'s synchronous return path).
   - Create `src/lib/llm-budget.ts` (`globalSingleton`-backed daily UTC call counter capped by `LLM_DAILY_MAX_CALLS`, default `2000`, `0` disables cap) exporting `consumeLlmCall(): { allowed: boolean; used: number; limit: number }` and `resetLlmBudgetForTest(): void`. Call `consumeLlmCall()` once per outbound attempt inside `translatePromptToStrategyIR` (`src/lib/strategy-ir/llm-translator.ts`); when `!allowed`, return `{ ok: false, error: "daily_budget_exceeded" }` (which `agent-genui.ts:391` routes cleanly to local fallback). In `resolveLlmConfig()` (`llm-translator.ts`), when `NODE_ENV === "production"`, reject any `LLM_BASE_URL` whose protocol is not `https:` unless hostname is `localhost`, `127.0.0.1`, or `::1` with `{ ok: false, error: "insecure_llm_base_url" }`.
4. **Shared CoinGecko Gateway, Backpressure on `inFlight*` & 40-Line RPC Backoff Helper:**
   - Add `redirect: "error"` for public/non-Pro fetches in `src/lib/coingecko-budget.ts:133`.
   - Route CoinGecko/GeckoTerminal calls in `markets`, `pool-full`, `trades-holders`, `compare`, `cross-intel`, `tick`, `protocol-simulate`, and `protocol-tx/rpc.ts:860` through `src/lib/coingecko.ts` (`fetchJsonWithFallback` / `fetchRawTokenInfo` / `fetchRawPoolTrades` / `freshPoolSnapshot`) so all callers share `Retry-After` deferral and `pendingMarketReads`.
   - In `compare`, `cross-intel`, and `tick`: cap `inFlight*` map size (`MAX_INFLIGHT = 64`) by returning HTTP `503` + `Retry-After: 3` instead of evicting running entries. Lower `/api/terminal/compare` rate limit from `60/min` to `20/min` per IP.
   - Propagate `request.signal` without modifying out-of-boundary helpers (`solana-wallet-rpc.ts`, `protocol-tx/*`): wrap top-level async work in `compare`, `cross-intel`, `protocol-simulate`, and `solana-wallet` with `raceWithSignal(work, request.signal)` (returning HTTP `499` / empty aborted response on client disconnect while letting shared `inFlight*` promises settle on their own deadline), and pass `signal` directly to in-boundary `fetch` calls inside `agent-genui.ts`.
   - Extract `src/lib/rpc-backoff.ts` (~40 lines, promoting `mint-rpc.ts`'s `globalThis.__daNeonMintBackoff`) exporting `isRpcBackedOff(url: string, method?: string): boolean` and `recordRpcFailure(url: string, method: string | undefined, statusOrCode: number, retryAfterHeader?: string | null): void` with TTLs matching `mint-rpc.ts:50-54` (`429 → 60_000ms`, `403/401/-32601 → 300_000ms`, honoring numeric `Retry-After` header if larger), keying `-32601` strictly by `(url, method)` and `429/403/401` by `url`. Wire into `mint-rpc.ts` (explicit method names) and `protocol-tx/rpc.ts` (`simulateVersionedTxBase64` with method `"simulateTransaction"`, and `withFailoverConnection` parsing `429`/`403`/`401` from `@solana/web3.js` errors under `url` only; keep `ChunkedConnection` intact for `publicnode.com`).
5. **Update `README.md`:** Document newly live PR 2.1 controls (`MAX_STREAMS_PER_IP=2`, unified `coingecko.ts` `Retry-After`, `LLM_DAILY_MAX_CALLS`, and global concurrency caps).

**Test Plan (`pr21-single-node-guards.test.ts`):**
- `session-store`: unknown client `sessionId` is never adopted (server generates a fresh `ses_...`); `MAX_SESSIONS_PER_CLIENT = 32`.
- `whiteboard-plan`: invalid `pinnedTarget` returns `400` without increasing `getHarnessSessionCount()`.
- `CandleHub`: 1 IP opening 3 distinct pools gets `capacity` on the 3rd; IP A leaving a feed shared with IP B frees IP A's stream slot without dropping IP B.
- `llm-budget`: exceeding `LLM_DAILY_MAX_CALLS` blocks outbound LLM calls; non-HTTPS `LLM_BASE_URL` rejected in production.
- `concurrency-limit`: `(cap + 1)`th concurrent request returns `503` + `Retry-After`.
- `rpc-backoff`: `-32601` on `getTokenLargestAccounts` does not back off `getAccountInfo` on the same RPC URL.

**Verification Gate:** `pnpm test && pnpm run typecheck && pnpm lint && pnpm build`

---

### PR 2.2 — Single-Node Docker, `SIGTERM` Instrumentation & `next.config.ts` Hardening

**Goal:** Ensure clean Docker builds, zero-hang `SIGTERM` shutdowns, safe HTTP/HTTPS headers, and accurate `.env.example`.

**File Boundary:**
- **Create:** `src/instrumentation.ts`
- **Modify:** `Dockerfile`, `.dockerignore`, `next.config.ts`, `.env.example`, `README.md`

**Actionable Steps:**
1. **Clean `SIGTERM` Shutdown via `src/instrumentation.ts`:**
   - Create `src/instrumentation.ts` exporting `async function register()`:
     - Guard strictly with `if (process.env.NEXT_RUNTIME !== "nodejs") return;`.
     - Guard listener registration once via `(globalThis as typeof globalThis & { __daNeonShutdownHooked?: boolean }).__daNeonShutdownHooked` (strict TypeScript safe).
     - On `SIGTERM` and `SIGINT`, call `candleHub().shutdown()` (added in PR 1.2; closes all upstream CoinGecko WS and emits terminal `{ type: "snapshot", reason: "unavailable" }` to every active SSE viewer so Next.js standalone `server.close()` drains immediately). **Do NOT call `process.exit()`** — let Next.js standalone finish draining in-flight HTTP responses and exit cleanly.
2. **`Dockerfile` & `.dockerignore` Hardening:**
   - Pin BOTH `FROM` lines (`base` at `L8` and `runner` at `L29`) to `FROM node:22.14-alpine`, install `tini` (and `libc6-compat`) in `runner`, and set `ENTRYPOINT ["/sbin/tini", "--"]` with `CMD ["node", "server.js"]`.
   - Do **not** hardcode `NODE_OPTIONS=--max-old-space-size=...` in `Dockerfile` (document runtime override in `.env.example` & `README.md`) and do **not** add `ARG NEXT_PUBLIC_SOLANA_RPC_URL`.
   - Quiet healthcheck preserving `${PORT:-3000}`: `wget -qO /dev/null "http://127.0.0.1:${PORT:-3000}/api/health" || exit 1`.
   - Add `docs/`, `scripts/`, `src/**/__tests__/`, `*.md`, `coverage/` to `.dockerignore`.
3. **`next.config.ts`, `.env.example` & `README.md` Cleanup:**
   - Remove unconditional `Strict-Transport-Security` header (`L58-62`); emit HSTS **only** when `process.env.ENABLE_HSTS === "true"` (default off; terminate HSTS at Nginx/Caddy).
   - Set `poweredByHeader: false`.
   - Remove unused `extractRpcOrigins` / `NEXT_PUBLIC_SOLANA_RPC_URL` (`L3-13, L50`). Because 100% of client fetches hit same-origin `/api/*` (all RPC, Jupiter, CoinGecko, Kamino, Jito calls run server-side and wallet signing uses injected browser extensions), tighten `CONNECT_SRC_ORIGINS` strictly to:
     ```ts
     const CONNECT_SRC_ORIGINS = [
       "'self'",
       ...(isProd ? [] : ["ws://localhost:*", "http://localhost:*", "ws://127.0.0.1:*", "http://127.0.0.1:*"]),
     ].join(" ");
     ```
     Add `form-action 'self'` to CSP.
   - Keep Google Fonts in `layout.tsx` untouched (offline-safe; do not migrate to `next/font/google`).
   - Update `.env.example` and `README.md` to document: `TRUST_PROXY_PLATFORM` (`proxy`, `none`, `false`, `off`), `ENABLE_HSTS`, `LLM_DAILY_MAX_CALLS`, `LIVE_CANDLES_MAX_STREAMS_PER_IP`, `DEEPSEEK_API_KEY`, `COINGECKO_WS_DAILY_CREDITS=3000` (no comma), `NEXT_OUTPUT_STANDALONE`, and optional runtime `NODE_OPTIONS=--max-old-space-size=1536`.

**Verification Gate:** `pnpm test && pnpm run typecheck && pnpm lint && pnpm build` (plus `docker build -t daneon .` if Docker daemon is available).

---

### PR 3.1 — Delete Verified Pure Dead v1 Code & Retire Unreachable `QuantPanel`

**Goal:** Remove ~2,600+ LOC of 100% dead/unreachable v1 code in strict topological order, consolidate workspace/dock storage, and eliminate split-brain layout bugs.

**File Boundary:**
- **Delete:**
  - `src/whiteboard/a2ui-bridge.ts`
  - `src/lib/__tests__/a2ui-bridge.test.ts`
  - `src/lib/quant.ts`
  - `src/lib/quant-history.ts`
  - `src/lib/__tests__/quant.test.ts`
- **Create:** `src/lib/math/clmm-apr.ts` (~60 LOC pure leaf extracted from `harness/quant-calculator.ts`), `src/lib/__tests__/pr31-storage-migration.test.ts`
- **Modify:**
  - `package.json`, `pnpm-lock.yaml` (remove unused `@a2ui/web_core` devDep)
  - `src/panels/quant/QuantPanel.tsx` (replace 1,341 LOC with 15-line `"Legacy panel retired"` bilingual shim accepting `export interface QuantPanelProps { node: WhiteboardNodeItem; onClose?: () => void }`)
  - `src/whiteboard/layout.ts` (delete `evaluateCustomCalc`, `createDefaultCustomCalcConfig`, `createInitialWhiteboardGraph`, `getMinNodeDimensions`, `getBoardPanelDimensions`, and `COMPACT_*`/`EXPANDED_*` board-mode constants; rewrite `getNodeDimensions(node)` to drop `boardExpanded`/`compactCustom*` branches and return `{ width: meta.defaultWidth, height: node.collapsed ? 72 : meta.defaultHeight }` from `NODE_KIND_META`; keep `DEFAULT_NODE_PARAMS`, `normalizeNodeParams`, `sanitizeNodeId`, `NODE_KIND_META`, `createUniqueNodeId`, `applyDagreLayout`)
  - `src/whiteboard/types.ts` (remove `createInitialWhiteboardGraph` re-export)
  - `src/components/workbench/DaNeonWorkbench.tsx` (remove dead `handleBranchFromNode`, unused `initialTierLabel` & `onRunSlashCommand` props; remove `DOCK_LAYOUT_STORAGE_KEY` import while keeping `localStorage.removeItem("daneon_dock_layout_v1")` + `LEGACY_DOCK_LAYOUT_V2_KEY` + `DOCK_LAYOUT_V3_STORAGE_KEY` cleanup inside `WorkbenchErrorBoundary.handleRecover`; fix `handlePlanApplied` at `L1765-1768` to set `const targetNewTabId = pendingAiNodeIdRef.current;` instead of hijacking unrelated `new-tab` nodes)
  - `src/components/workbench/DockviewWorkspace.tsx` (add `didRestoreLayoutRef = useRef(false)`; defer `restoreOrBuild(readDockLayoutV3())` to an effect gated on `hydrated && apiRef.current && !didRestoreLayoutRef.current`, set `didRestoreLayoutRef.current = true` after restore, and guard `writeDockLayoutV3` in `onDidLayoutChange` with `if (!didRestoreLayoutRef.current) return;`; inside `applyLayoutJson`, call `writeDockLayoutV3(apiRef.current.toJSON())` right after `restoreOrBuild(layout)` so `/load` persists immediately; remove dead `onBranchNode`/`onRunSlashCommand` props)
  - `src/panels/PanelRenderer.tsx` (delete dead `onBranchNode` prop; **keep** `onRemoveNode?: (nodeId: string) => void` and pass `onClose={onRemoveNode ? () => onRemoveNode(node.id) : undefined}` into `<QuantPanel node={node} onClose={...} />`)
  - `src/lib/genui/tools.ts` (delete `AGENT_TOOLS` `L1204-1382`, `executeToolCall` `L1416-1660`, `AgentToolRunner.runQuantMath` `L1127-1157`, and `AgentToolRunner.runVerifyFormulaSpec` `L1159-1201`)
  - `src/lib/harness/quant-calculator.ts` (delete unused 6-mode calculators; keep thin re-exports `export { computeClmmBaseWeight, computeClmmSmoothEffectiveApr } from "@/lib/math/clmm-apr"` so zero external callers need edits)
  - `src/lib/genui-engine.ts` (delete `buildLeverageLpCashflowFallbackSpec` and `buildDcaLadderFallbackSpec`, lines `2477-2767`)
  - `src/panels/genui/GenUiPanel.tsx` (replace `spec ?? buildLeverageLpCashflowFallbackSpec(...)` at `L186-189` with explicit localized empty/unavailable state)
  - `src/lib/strategy-ir/llm-translator.ts`, `src/lib/strategy-ir/index.ts`, `src/lib/agent-genui.ts` (delete `patchPinnedGenUiSpecWithLlm` substring-shortener LLM round-trip)
  - `src/store/workbenchStore.ts` & `src/lib/commands.ts` & `src/lib/storage-keys.ts` (delete write-only `daneon_dock_layout_v1` & `store.dockLayoutJson`; retire duplicate `daneon_workspaces_v1` persistence in `commands.ts`; raise `MAX_SAVED_WORKSPACES` in `workbenchStore.ts` to `20` so previously saved `/save` entries are never truncated; add backward-compatible deserializer in `workbenchStore.ts` normalizing legacy `commands.ts` records by stripping `nodeCount` and defaulting missing `dockLayout` to `null`)
  - `README.md` (remove stale label-shortener LLM claim at `L91` and retired `QuantPanel`/`quant-history` mentions)
  - **Tests to update:** `polish-wave-regressions.test.ts`, `genui-engine.test.ts`, `harness-math-verifier.test.ts`, `defi-business-logic-audit.test.ts`, `pbt-quant-ast-backtest.test.ts`, `quant-history-integrity.test.ts` (**keep file** — remove only the 2 deleted imports `../quant` & `../quant-history` plus `currentBasketHistory` `L120-122` and `computeLpSimulation` `L243, L249-250` assertions while preserving all `/api/quant`, `quant-pro.ts`, `closed-candles.ts`, `pool-full`, and `swap-prefill.ts` tests), `submission-guards.test.ts`, `assistant-fidelity.test.ts`, `commands.test.ts`. *(Note: `execution-flow.test.ts:248` already migrated off `buildLeverageLpCashflowFallbackSpec` in PR 1.1.)*

**Exact Topological Deletion Order inside PR 3.1:**
1. Replace `QuantPanel.tsx` with 15-line `"Legacy panel retired"` shim (`QuantPanelProps = { node: WhiteboardNodeItem; onClose?: () => void }`) and wire `onClose` from `PanelRenderer.tsx`'s retained `onRemoveNode`.
2. Remove `evaluateCustomCalc` & `createDefaultCustomCalcConfig` from `whiteboard/layout.ts` (and simplify `getNodeDimensions`) → delete `src/lib/quant.ts` & `src/lib/quant-history.ts` *(keep `src/lib/quant-pro.ts` and `src/app/api/quant/route.ts`!)*.
3. Delete `a2ui-bridge.ts` + `@a2ui/web_core`.
4. Delete `AGENT_TOOLS`, `executeToolCall`, `AgentToolRunner.runQuantMath`, and `AgentToolRunner.runVerifyFormulaSpec` in `tools.ts` → extract `src/lib/math/clmm-apr.ts` and prune `harness/quant-calculator.ts` while keeping its thin `computeClmmBaseWeight`/`computeClmmSmoothEffectiveApr` re-exports.
5. Delete `buildLeverageLpCashflowFallbackSpec`, `buildDcaLadderFallbackSpec`, `patchPinnedGenUiSpecWithLlm`.
6. Unify `daneon_workspaces_v1` (`MAX_SAVED_WORKSPACES = 20`) + remove `daneon_dock_layout_v1` + fix `/load`, `handlePlanApplied`, & pre-hydration `DockviewWorkspace` restore + update `README.md`.

**Verification Gate:** `pnpm test && pnpm run typecheck && pnpm lint && pnpm build`

---

### PR 3.2 — Remove ~1,900 LOC Unreachable Mainnet UI/Route Signing & Fix Execution/Graph/Chat Races

**Goal:** Delete ~1,900 LOC of unreachable client/route Mainnet signing code (shrinking `ExecutionFlowPanel.tsx` & `PortfolioPanel.tsx` by 20–30%) and fix remaining `ExecutionFlowPanel`, `StrategyFlowGraph`, `PortfolioPanel`, and `RightAiChatPane` UI/streaming races. *(Note: `element-patch.ts` `strategySource` preservation was already completed in PR 1.1.)*

**File Boundary:**
- **Create:** `src/lib/__tests__/pr32-execution-cleanup.test.ts`
- **Modify:**
  - `src/panels/execution/ExecutionFlowPanel.tsx`
  - `src/panels/portfolio/PortfolioPanel.tsx`
  - `src/components/execution/StrategyFlowGraph.tsx`
  - `src/app/api/protocol-tx/route.ts`
  - `src/app/api/solana-send/route.ts`
  - `src/components/workbench/right/RightAiChatPane.tsx`
  - **Tests to update:** `src/lib/__tests__/architecture-hardening.test.ts`, `src/lib/__tests__/mainnet-execution-integration.test.ts`

**Actionable Steps:**
1. **Delete ~1,900 LOC Unreachable Mainnet Signing Code:**
   - `src/panels/execution/ExecutionFlowPanel.tsx`: delete `signMainnetSwapStep` (`L1974-2493`), `signMainnetProtocolStep` (`L2502-3114`), real-mode signing branches in `executeSingleStep` (`L3799-4004`), `resolveAuthoritativeMintDecimals` (`L831-934`), `base64ToBytes`/`bytesToBase64`, `@solana/web3.js` (`Keypair`, `VersionedTransaction`) imports, `isExternalRealStep = false` dead branches, now-unused helper `isNativeRealSwapStep` (`L5188-5196`), and hide `"Step-by-Step" / "1-Click Batch"` toggle when `pipelineLocked === true`. Keep read-only status/Solscan link display for any legacy persisted `txSignature` in `localStorage`.
   - `src/panels/portfolio/PortfolioPanel.tsx`: delete `liveRebalanceLegs` (`L508-542`), `executeLiveJupiterSell` (`L544-927`), `handleQuickLiveSell` (`L929-974`), `handleExecuteLiveRebalance` (`L976-1035`), `portfolio-live-rebalance-bar` (`L1377-1432`), now-unused state/variables `rebalancingLive` / `showLiveRebalanceBar` (`L267-268`), and `@solana/web3.js` `VersionedTransaction` import.
   - `src/app/api/protocol-tx/route.ts:63-119` & `src/app/api/solana-send/route.ts:91-260`: keep the clean HTTP `403` policy-disabled response (with `Cache-Control: no-store`) and remove the unreachable post-403 signing/relay bodies (`src/lib/protocol-tx/*` stays intact for `/api/protocol-simulate` & `jito.ts:279`).
2. **Fix Remaining High-Impact Execution/Graph/Portfolio/Chat UI Bugs:**
   - `ExecutionFlowPanel.tsx`:
     - Add `const simulateAllInFlightRef = useRef(false);` and `const generation = scopeGeneration.current;` inside `handleSimulateAll` (`L4235`); replace `runAllBusy` re-entry checks with synchronous refs (`batchInFlightRef` / `simulateAllInFlightRef`); guard BOTH `finally` blocks (`handleSimulateAll` `L4235`, `handleRunBatch` `L4428`) with `if (generation === scopeGeneration.current)`; AND in the scope-reset `useEffect` (where `scopeGeneration.current += 1`), explicitly abort active `AbortController`s and reset `batchInFlightRef.current = false`, `simulateAllInFlightRef.current = false`, and `setRunAllBusy(false)` so switching pools mid-batch never deadlocks the refs.
     - Add `AbortController` to `/api/protocol-simulate` fetches; align Graph node numbering & scenario filtering (`L747-789, 4985`).
     - Show `"Acknowledge risk & unlock"` (`L4909`) **only** on audit danger blocks, and update `resolveStepDependencyLock` (`L983-994`) so `auditDone` includes `(auditStatus === "blocked" && allowDangerOverride)` (unlocking downstream steps when audit danger is acknowledged).
     - Memoize Demo step settlement previews outside `.map()` render (`L5204-5211`).
   - `StrategyFlowGraph.tsx:1206-1217`: attach `ResizeObserver` via callback ref (or re-run effect when `graph.nodes.length > 0`) so mounting empty never freezes width at `640px`.
   - `PortfolioPanel.tsx:256-260, 2152-2153`: add in-flight lock on `editRun` (`close`/`remove`) to prevent double-click CAS toasts; do not pass `mismatched`/suspicious `run.poolAddress` to `onOpenPoolChart`.
   - `RightAiChatPane.tsx:785-792, 996`: build `nextGraph` from fresh `storeSnap.graph` (not stale `graphRef.current`), wrap NDJSON streaming in `try/finally` calling `reader.cancel().catch(() => {})` / `reader.releaseLock()`, and add a Stop/Cancel button during `submitting === true`.

**Verification Gate:** `pnpm test && pnpm run typecheck && pnpm lint && pnpm build`

---

### PR 3.3 — Delete 1,085-LOC Legacy Execution Heuristics, Hoist `evaluateGenUiApp` & Add Cycle Ratchet

**Goal:** Eliminate the biggest remaining v1 regression generator (`execution-flow.ts:1512-2597`), eliminate 17× per-frame full-spec re-evaluations, convert pure-type edges inside `Cycle SCC #1`, and lock in a CI ratchet against future import cycles.

**File Boundary:**
- **Create:** `scripts/check-cycles.mjs`
- **Modify:**
  - `src/lib/execution-flow.ts`
  - `src/lib/execution-step-metrics.ts`
  - `src/panels/genui/GenUiPanel.tsx`
  - `src/components/workbench/DaNeonWorkbench.tsx`
  - `src/lib/types.ts` (move `LiveTradeRecord` interface here)
  - `src/lib/swap-confirmation.ts` & `src/store/workbenchStore.ts` (import `LiveTradeRecord` from `@/lib/types` and re-export `export type { LiveTradeRecord } from "@/lib/types"` from `workbenchStore.ts`)
  - `src/lib/solana-onchain.ts` & `src/lib/agent-genui.ts` (convert type-only imports/re-exports to `import type` / `export type`; **keep** `solana-onchain.ts`'s runtime re-exports of leaf modules `solana-assets.ts` and `pretrade-risk.ts` intact so zero out-of-boundary callers break)
  - `package.json` (add `"check:cycles": "node scripts/check-cycles.mjs"`)
  - **Tests to update:** `src/lib/__tests__/execution-flow.test.ts`, `src/lib/__tests__/execution-steps-ssot.test.ts`, `src/lib/__tests__/defi-business-logic-audit.test.ts`, `src/lib/__tests__/boost-ssot-regressions.test.ts`, `src/lib/__tests__/flagship-genui.test.ts`, `src/lib/__tests__/strategy-runs.test.ts` (remove remaining `genUiNode: null` legacy keyword-heuristic synthesis tests; assert empty `"Analysis only"` instead).

**Actionable Steps:**
1. **Delete 1,085-LOC Legacy Keyword-Heuristic Branch:**
   - In `src/lib/execution-flow.ts:944-2597`: retain only the v2 SSOT compiler (`spec.executionSteps` → `ExecutionFlowConfig` + `step_1_audit` prepend). When `!spec`, `spec.executionSteps` is empty/missing, or `executionIssue(spec, pool)` is truthy, return `{ steps: [], edges: [], ... }` (`"Analysis only"`). Delete lines `1512-2597` (`isWalletSurgery`, `hasBalancedMultiPoolVars`, `isJitoStrategy`, `isExternalLendStrategy`, `isKaminoStrategy`, `isRwaGoldStrategy`, `isSpotLpSplit`, `isPureClmmLp`, default swap/DCA heuristics) and delete `parsePromptCapitalUsd` / `parsePromptBoundsPct`.
   - In `src/components/workbench/DaNeonWorkbench.tsx:1615-1623`: when reopening an existing `execution-flow` tab whose source `genui-app` spec changed, refresh the flow tab's config instead of focusing stale pre-edit steps.
2. **Hoist `evaluateGenUiApp` (10-Line Fix for 17× Per-Frame Re-Evaluation):**
   - Add optional `preEvaluated?: EvaluatedGenUiApp` parameter to `resolveLiveStepMetrics` (`src/lib/execution-flow.ts:2784-2840`) and `resolveLiveExecutionEdges` (`L3105-3115`).
   - Compute `evaluateGenUiApp` **once** at the top of `resolvePipelineMetrics` (`src/lib/execution-step-metrics.ts:339-348`) and pass it to every step; in `src/panels/genui/GenUiPanel.tsx:281-322`, pass the already-evaluated `evaluated` object instead of re-evaluating per step.
3. **Opportunistic Cycle Shrinkage + Concrete CI Ratchet (`scripts/check-cycles.mjs`):**
   - Move `LiveTradeRecord` to `src/lib/types.ts`, import it in `swap-confirmation.ts` & `workbenchStore.ts`, and re-export `export type { LiveTradeRecord } from "@/lib/types"` from `workbenchStore.ts` (eliminates even the type-level `swap-confirmation.ts ↔ workbenchStore.ts` cycle).
   - Convert pure-type imports/re-exports inside `solana-onchain.ts`, `agent-genui.ts`, `execution-flow.ts`, and `execution-step-metrics.ts` to `import type` / `export type`.
   - Implement `scripts/check-cycles.mjs` using `typescript` (`ts.createSourceFile`, already in `devDependencies`):
     - Scan all `src/**/*.{ts,tsx}` excluding `src/**/__tests__/**`.
     - Collect value edges from `ImportDeclaration` (skipping `importClause?.isTypeOnly` or named-import lists where every specifier is `isTypeOnly`), `ExportDeclaration` with `moduleSpecifier` (skipping `isTypeOnly`), and string-literal dynamic `import("...")`.
     - Resolve `@/*` → `src/*` and relative specifiers trying exact path, `.ts`, `.tsx`, `/index.ts`, `/index.tsx`.
     - Compute Tarjan strongly connected components (`scc.length > 1` or self-loop), count total files in cycles, and assert `totalFilesInCycles <= MAX_CYCLE_FILES` (hardcoded integer constant locked to the post-PR-3.3 measured count), printing sorted SCC lists and exiting `1` on regression.

**Verification Gate:** `pnpm test && pnpm run typecheck && pnpm lint && pnpm build && pnpm run check:cycles`

---

## 3. Copy-Paste Codex (Astra 6.3) Execution Prompts

Use a **brand-new Codex session for each PR**. Commit on `main` after verifying each PR before starting the next.

```text
Read `docs/designs/single-node-remediation.md` (especially Section 0 Hard Prohibitions) and the relevant `src/lib/**/EGM.md` files.

Implement ONLY **PR <X.Y>** from `docs/designs/single-node-remediation.md`.
Strict rules:
- Touch ONLY files inside PR <X.Y>'s File Boundary (do not modify files belonging to other PRs).
- Follow every Hard Prohibition in Section 0 without exception.
- Implement every Actionable Step and Test Plan item listed for PR <X.Y>.
- Run the exact Verification Gate commands for PR <X.Y> and confirm all exit 0.
- Do NOT run `git commit` or `git push`. Stop and report the exact files changed and verification output.
```
