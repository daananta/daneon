# Demo Ledger & Settlement (`src/lib/demo`)

## Overview
Deterministic double-entry Demo (paper-trading) ledger, strategy-run planning, protocol settlement (Jupiter/Jito swaps, Kamino principal-only lending, Orca/Raydium/Meteora LP inventory), receipt reconciliation, cross-tab write serialization, and v1/v2 `Storage` migration logic for `PaperWalletState` and `StrategyRunRecord`.

## Interface
- `[inventory.ts:LedgerError]` — `Error` subclass carrying bilingual Vietnamese/English error messages (`vi`, `en`).
- `[inventory.ts:requireQuantity]` — Assertion function validating finite positive numbers, integer `decimals` in `[0, 18]`, precision `<= decimals`, and native atom count `<= Number.MAX_SAFE_INTEGER`.
- `[inventory.ts:DemoInventory]` — Transaction-local draft ledger holding shallow-cloned `wallet: PaperWalletState` and `changes: DemoChange[]`, exposing `changeDebt(key, delta)` and `transfer({ account, key, mint, quantity, poolAddress, release })`.
- `[lending.ts:settleLending]` — Settles Kamino actions (`kamino-supply`, `lp-withdraw`, `kamino-repay`, `kamino-borrow`, `kamino-collateral`) on a `DemoInventory` draft; returns `debtKey` for borrow/collateral steps.
- `[liquidity.ts:settleLiquidity]` — Settles `lp-deposit` and `lp-withdraw` on `orca`, `raydium`, and `meteora` pools on a `DemoInventory` draft; returns `{ scale, bookedUsd }`.
- `[positions.ts:DEMO_DEFI_MINT_PREFIX]`, `[positions.ts:DEMO_KAMINO_COLLATERAL_PREFIX]`, `[positions.ts:DEMO_KAMINO_SUPPLY_PREFIX]`, `[positions.ts:DEMO_KAMINO_DEBT_PREFIX]`, `[positions.ts:DEMO_LP_PREFIX]` — Synthetic custody-key prefixes (`"defi:"`, `"defi:kamino-collateral:"`, `"defi:kamino-supply:"`, `"defi:kamino-debt:"`, `"defi:lp:"`).
- `[positions.ts:demoUnderlyingMint]` — Extracts the underlying asset mint from Kamino supply/collateral and LP inventory keys.
- `[positions.ts:demoPriceSources]` — Deduplicates non-USDC, non-`defi:` `{ mint, poolAddress }` price sources across spendable and locked positions.
- `[receipt.ts:DemoAccount]`, `[receipt.ts:DemoChange]`, `[receipt.ts:DemoReceipt]` — Double-entry custody account union (`"wallet" | "supply" | "collateral" | "debt" | "lp"`) and receipt schemas.
- `[receipt.ts:isDemoReceipt]` — Runtime validator for `DemoReceipt`.
- `[receipt.ts:demoReceiptChips]`, `[receipt.ts:describeDemoReceipt]` — Bilingual receipt formatters producing UI tone chips and joined summaries.
- `[reconcile.ts:reconcilesReceipt]` — Verifies exact zero-sum agreement between `before`/`after` `PaperWalletState` custody buckets and `receipt.changes`.
- `[reconcile.ts:hasDemoWriteLock]`, `[reconcile.ts:serializeDemoWrite]` — Browser Web Locks API availability check and exclusive origin-lock wrapper (`"daneon.demo.wallet"`).
- `[run.ts:DemoPlan]`, `[run.ts:matchesDemoPlan]`, `[run.ts:pinDemoPlan]` — Plan snapshot type, step-identity/sizing validator, and decimal-aware plan pinning.
- `[run.ts:demoTokenQuantity]` — Resolves Kamino `jitoSOL` collateral quantity from an executed dependent Jito stake receipt.
- `[settle.ts:DemoOrder]`, `[settle.ts:DemoSettlement]`, `[settle.ts:settleDemoStep]` — Unified deterministic settlement entry point shared by preview and execution, returning `DemoSettlement` or `{ ok: false; vi; en }`.
- `[stored-runs.ts:STRATEGY_RUNS_STORAGE_KEY]`, `[stored-runs.ts:MAX_STRATEGY_RUNS]` — Legacy storage key (`"daneon_strategy_runs_v1"`) and 40-run cap.
- `[stored-runs.ts:isValidDemoRun]`, `[stored-runs.ts:readStoredRuns]`, `[stored-runs.ts:realHistoryUpdate]` — Demo run validator, v1/v2 combined storage reader, and real-mode history update guard.

## Invariants
- `[inventory.ts:DemoInventory]` — Input `PaperWalletState` and existing `PaperPosition` entries are never mutated in place; discarding a draft rolls back both legs and allocated `costBasisUsd`.
- `[inventory.ts:requireQuantity]` / `[inventory.ts:exact]` — All ledger amounts must convert losslessly to native integer units within `Number.MAX_SAFE_INTEGER` and `0 <= decimals <= 18`; negative USDC balances, repayments exceeding principal, missing exact-mint balances, or destination decimal mismatches throw `LedgerError`.
- `[lending.ts:settleLending]` / `[lending.ts:repay]` — Loans are scoped by `encodeURIComponent(runId) + ":" + encodeURIComponent(stepId) + ":"` and cannot be recorded twice; repayments must resolve a single matching USDC loan and single matching collateral key; sub-$1 repayments must equal the full remaining principal; collateral release is principal-only (`BigInt` atoms rounded down, final atom released only at zero principal, no interest/rewards).
- `[liquidity.ts:settleLiquidity]` — Requires a non-executable `sim.verifiedAccounts` pool owned by `PROTOCOL_PROGRAM_IDS[protocol].programId` for a non-USDC/USDC pair; `lp-withdraw` only returns the exact full recorded basket matching `lpPrincipalUsd === amountUsd`; `lp-deposit` linked to an executed Jupiter prep step scales both legs uniformly downward if prep settled short and rejects mismatched prep mints.
- `[positions.ts:demoUnderlyingMint]` / `[positions.ts:demoPriceSources]` — Supply, collateral, and LP inventory keys end with `:<underlyingMint>`, and spendable spot positions take precedence over locked positions when selecting `poolAddress`.
- `[receipt.ts:DemoChange]` / `[receipt.ts:isDemoReceipt]` — Positive `debt` quantity is a liability increase (never spendable cash); valid receipts contain `>= 2` finite non-zero changes, `lpScale` in `(0, 1]`, and paired `borrowedFrom`/`borrowedSpent` fields.
- `[reconcile.ts:reconcilesReceipt]` / `[reconcile.ts:serializeDemoWrite]` — Every published settlement must zero out all `(account, mint)` deltas across `before`, `after`, and `receipt.changes` with `key === pos.mint` and `pos.amount > 0`; cross-tab persistence refuses to run when `navigator.locks` is unavailable.
- `[run.ts:pinDemoPlan]` / `[run.ts:demoTokenQuantity]` — Nonzero scaled allocations below one atom are preserved unrounded rather than truncated to `0`; Kamino `jitoSOL` collateral estimates may only be replaced by an executed Jito step's booked wallet receipt (returning `undefined` if a declared dependency is missing).
- `[settle.ts:validate]` / `[settle.ts:applyFunding]` / `[settle.ts:settleSwap]` / `[settle.ts:settleDemoStep]` — Rejects read-only wallets, `loopIterations > 1`, sub-$1 amounts (except `kamino-repay`), closed/re-executed/non-demo runs, `sim.dryRunResized`, `reserve`/`solana-audit` steps, and simulations lacking `public-dry-run` `bpf-tx-simulation` evidence from `PUBLIC_DRY_RUN_SIGNER` invoking the expected program ID; enforces single-source prior-step consumption (`receipt.consumed`) and live unspent loan credit (`borrowedFrom`/`borrowedSpent`); gates `ok: true` on `reconcilesReceipt`.
- `[stored-runs.ts:readStoredRuns]` / `[stored-runs.ts:realHistoryUpdate]` — Once combined v2 storage exists (`snapshotVersion` or `demoRuns`), `wallet.demoRuns` is authoritative even when empty and legacy v1 Demo runs are never restored; corrupted/duplicate/overflowing entries set `readOnly = true` or `runsRaw = undefined` to block partial overwrites; real-mode updates cannot alter v1 Demo runs or exceed the shared 40-slot cap.

## Side Effects
- `[inventory.ts:DemoInventory]` / `[lending.ts:settleLending]` / `[liquidity.ts:settleLiquidity]` — Mutate the transaction-local `DemoInventory` draft (`wallet.usdcBalance`, `wallet.positions`, `changes`) in memory; `settleDemoStep` does not persist externally.
- `[reconcile.ts:serializeDemoWrite]` — Acquires the exclusive browser Web Lock `"daneon.demo.wallet"` via `navigator.locks.request` and runs the caller's `commit` callback.
- `[stored-runs.ts:readStoredRuns]` — Reads `STRATEGY_RUNS_STORAGE_KEY` from the passed `Storage` instance (`storage.getItem`).

## Verification
- Run: `pnpm test`
