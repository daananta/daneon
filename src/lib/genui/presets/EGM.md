# GenUI Presets

## Overview
Deterministic builders that compile gathered Solana risk evidence and wallet surgery audits into pre-trade verdict summaries and interactive GenUI micro-app specifications (`GenUiAppSpec`) for portfolio stress-testing and wallet rebalancing.

## Interface
- `[quick-verdict.ts:buildVerdictChecklistFromEvidence]` — Compiles a `PreTradeVerdictSummary` from `GatheredEvidence`, an optional `SolanaPool`, `tradeAmountUsd`, and `stopLossPct` (default `20`).
- `[quick-verdict.ts:formatConciseVerdictTitle]` — Formats a localized (`vi` / `en`) header string summarizing a `PreTradeVerdictSummary` level and issue/warning/pass count.
- `[wallet-surgery.ts:buildWalletPortfolioStressSpec]` — Builds a `GenUiAppSpec` modeling a SOL drawdown stress test with CLMM LP fees and a 50/50 USDC + PAXG defensive shield.
- `[wallet-surgery.ts:BuildWalletSurgeryOptions]` — Input options interface (`report`, optional `pool`, `rebalanceTargetPool`, `solPool`, `paxgPool`, `isVi`) for wallet surgery spec construction.
- `[wallet-surgery.ts:buildWalletSurgerySpec]` — Builds a math-audited `GenUiAppSpec` (KPIs, holdings audit, optional 90d historical backtest, scenario table, payoff curve, capital split, and Jupiter execution steps) from a `WalletSurgeryReport`.

## Invariants
- `[quick-verdict.ts:buildVerdictChecklistFromEvidence]` Only accepts cached risk intelligence when `targetMint` is non-empty, `candidate.mint` and `candidate.onChain.mint` match `targetMint`, both `candidate.onChain.extensions` and `candidate.coingecko` are present, pool/mint cross-references match `initialPool`, and `fresh(Date.parse(candidate.onChain.fetchedAt), Date.now())` passes; stale or mismatched records are discarded (`risk = null`).
- `[quick-verdict.ts:buildVerdictChecklistFromEvidence]` Resolves Jupiter buy quotes via `plannerBuyQuote` only when both `targetMint` and `tradeAmountUsd != null` are supplied (falling back to `$2,000` trade size if neither `tradeAmountUsd` nor quote `amountUsd` is available).
- `[quick-verdict.ts:buildVerdictChecklistFromEvidence]` Uses on-chain RPC authority flags whenever `risk.onChain.ok` is true and only falls back to CoinGecko string flags (`parseCoinGeckoAuthorityFlag`) when RPC fails; flags `hasTransferHookAuthority` only when `!hasTransferHook`, `hasConfigurableTransferFeeAuthority` only when `transferFeeBps === 0`, and sets `poolTxns24h` to `null` unless both `buys24h` and `sells24h` are defined.
- `[wallet-surgery.ts:buildWalletPortfolioStressSpec]` Conserves 100% portfolio weight across formulas (`effLpAllocPct + effHedgeAllocPct + spotWeightPct === 100%`), floors `shockRatio` at `0.05`, saturates LP fee APR via `safeDiv(160 * scenarioAprPct, 160 + scenarioAprPct)` with a `0.45` factor when `abs(solShockPct) > 35`, models PAXG beta as `+0.10` on negative shocks / `+0.25` on positive shocks, and clamps `scenarioAprPct` to `[0, 450]` and `portfolioUsd` to `[500, max(250_000, round(initialPortfolioUsd * 2.5))]`.
- `[wallet-surgery.ts:buildWalletSurgerySpec]` Throws `Error("Cannot rebalance an incomplete or encumbered wallet")` if `report.ledger?.readOnly` is true or `report.riskySharePct == null` or `report.topRiskSharePct == null`.
- `[wallet-surgery.ts:buildWalletSurgerySpec]` Enforces strict capital conservation (`total0 === r0 + g0 + s0` rounded to 2 decimals) and partitions wallets into three mutually exclusive directions (`"deploy-from-stable"`, `"deploy-from-gold"`, `"derisk-to-defense"`), capping derisk `sellableUsd` to the single largest `risky` holding (`Math.min(r0, riskyHolding?.valueUsd ?? 0)`) because a single Jupiter sell instruction spends one mint.
- `[wallet-surgery.ts:buildWalletSurgerySpec]` Masks missing, `"—"`, fake-canonical, or homograph symbols (`detectTokenImpersonation`) to truncated mint addresses (`xxxx…xxxx`) and marks the spec `projectionOnly` (`"identity"` | `"funding"` | `"stale"`) unless canonical mints (`SOL_MINT`, `USDC_MINT`, `CANONICAL_SOLANA_MINTS.PAXG`), clean target pools, exact single-mint ledger funding within `$0.005001` (with strict `$1` USDC-only stable checks for stable treasuries and single-mint PAXG checks for gold treasuries), and fresh timestamps (`fresh(t, now)`) all hold.
- `[wallet-surgery.ts:buildWalletSurgerySpec]` Runs `verifyAndAttachMathAudit(spec, pool)` on every generated spec and attaches `walletExecution` (`observedAt = Math.min(...times)`, `binding = executionBinding(ready)`) exclusively when `projectionOnly` is `undefined`.
- `[wallet-surgery.ts:buildWalletSurgerySpec]` Caps `holdings-audit` to 8 holdings (max 4 flags each), attaches `balance.slot` only when `report.source === "mainnet-rpc" && report.balanceSlot`, and includes `historical-backtest` only when `report.solCandles90d.length >= 3` (`goldCandles` only when `report.goldCandles90d.length >= 2`).

## Side Effects
- `[quick-verdict.ts:buildVerdictChecklistFromEvidence]` Reads wall-clock time via `Date.now()` for on-chain risk freshness checks; no network, disk, or external state mutations.
- `[wallet-surgery.ts:buildWalletSurgerySpec]` Reads wall-clock time via `Date.now()` for freshness gating and invokes `verifyAndAttachMathAudit` and `executionBinding` synchronously in memory; no network, disk, or external state mutations.

## Verification
- Run: `pnpm test`
