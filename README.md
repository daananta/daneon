# DaNeon

**Solana Trading Terminal — Live On-Chain Safety, Multi-Protocol DeFi Simulation & Execution**

> Built for **Long Tail: a CoinGecko API Hackathon on Solana** — *Track: Trading & Financial Markets*

---

## Overview

Long-tail Solana trading requires jumping between charts, pool explorers, token-security checkers, Jupiter swap quotes, and spreadsheets for LP or leverage math. **DaNeon** unifies CoinGecko Pro market depth, Solana Mainnet RPC verification, Jupiter routing, and deterministic DeFi simulation inside one bilingual (`EN | VI`, auto-detected on first visit) trading workspace:

1. **Composable Multi-Protocol DeFi Chains (`Simulate → Execute`)**
   - Models linked Solana workflows end-to-end — e.g., *Stake 100 SOL on Jito (7% APY) → Collateralize jitoSOL on Kamino (40% LTV, 8% APR) → Swap 50% borrowed USDC to SOL on Jupiter → Deposit SOL/USDC CLMM LP on Orca (±15%, 30d)* — computing Kamino liquidation price, health factor, Net ROE, time-in-range, LST depeg stress, and `-30%` to `+40%` price shock matrices.
   - Every formula runs through a **zero-`eval` recursive-descent AST engine** and **5-stage automated math verifier** (`IL <= 0` via Jensen's Inequality, range monotonicity, exact Uniswap V3 asymmetric token splits), paired with a connected vertical execution pipeline (`Solana RPC`, `Jupiter`, `Orca`, `Raydium`, `Meteora`, `Kamino`, `Jito`).
   - Deterministic `0`-LLM-token fast-paths cover composable chains, symmetric/asymmetric CLMM LP vs HODL, 90-day OHLCV backtests, and pre-trade token checks — reserving LLM calls strictly for custom multi-branch or bespoke strategies.

2. **6-Check On-Chain Token Guard (No Arbitrary `/100` Scores)**
   - Inspects SPL and **Token-2022** mints live via multi-RPC fallback (`Mint`/`Freeze` authorities, `PermanentDelegate`, `TransferHook`, `Paused`, Top-10 holder concentration, pool hygiene, and real Jupiter swap price impact).
   - Distinguishes regulated RWAs (`PAXG`, `NVDAx`) and bridged assets (`cbBTC`, `ZEC`) from rug pulls and homograph impersonators (`ՍЅᎠТ`), backed by a server-side impersonation guard on `/api/jupiter-swap`.

3. **Real 90-Day CoinGecko Pro OHLCV Backtest**
   - Replays **90 real daily CoinGecko Pro candles** directly in the browser on closed-form V3/Whirlpool math — reporting historical Time in Range, realized 90-day LP fees, real net return, Max Drawdown vs HODL, and interactive range/horizon recalculation.

4. **Decoupled Pro DEX Swap, Paper Account & Live `.sol` Mainnet Portfolio**
   - **Swap & Wallet Rail**: Separated `Swap | Wallet` tabs with Jupiter multi-hop routing, custom slippage, priority fee, Jito MEV toggle, full-size Mainnet `simulateTransaction` dry-runs (`POST /api/jupiter-simulate`), and on-chain finality polling (`GET /api/solana-confirm`).
   - **Portfolio & Watch Address**: Track the `$1,000` Paper account or inspect any live Mainnet wallet or `.sol` SNS domain (e.g., `toly.sol`) with full SPL + Token-2022 balance scanning, 1-click defensive rebalance simulation (`PAXG` + `USDC`), and CSV trade export.
   - **Charting & Intelligence**: `lightweight-charts` candlesticks with historical scrollback (`1s` → `1D`), drawing tools, SMA/EMA/Bollinger/VWAP/RSI-14, multi-token `/compare`, `/whale` spike radar, and live trade tape.

---

## Screenshots

### 1. Main `SOL/USDC` Terminal, Decoupled Swap & Live Trade Tape
![DaNeon SOL/USDC Terminal and Decoupled Swap](public/screenshots/01-terminal-sol-swap.png)

### 2. Composable 4-Step DeFi Chain (`Jito → Kamino → Jupiter → Orca ±15%`)
![DaNeon 4-Step Composable DeFi Chain Simulation](public/screenshots/02-composable-4step-chain.png)

### 3. Live Mainnet `.sol` Wallet (`toly.sol`) Portfolio & Token-2022 Holdings
![DaNeon Live Mainnet Portfolio Dashboard](public/screenshots/03-portfolio-mainnet-wallet.png)

### 4. Real 90-Day CoinGecko Pro OHLCV Backtest (`SOL/USDC ±15% vs HODL`)
![DaNeon 90-Day CoinGecko Pro Backtest](public/screenshots/04-backtest-90d.png)

---

## Architecture

```mermaid
flowchart LR
  User["Solana Trader"] --> Shell["Dockview Workspace (Chart · Swap/Wallet · Portfolio · Assistant)"]
  Shell --> State["Zustand + React Query + 5m Idle-Paused 1s Tick Hub"]
  Shell --> API["Next.js 16 Route Handlers (/api/* · Rate-Limited & Pubkey-Validated)"]

  API --> CG["CoinGecko Analyst Pro / Demo / GeckoTerminal API"]
  API --> RPC["Multi-RPC Solana Mainnet (Token-2022, SNS .sol, simulateTransaction)"]
  API --> JUP["Jupiter Swap v1 API (Multi-Hop Quotes & VersionedTransaction)"]
  API --> Planner["Deterministic Fast-Path + Bounded LLM Planner"]

  Planner --> Verifier["Zero-eval AST Evaluator + 5-Stage Math & Semantic Verifier"]
  Verifier --> Sim["Interactive Simulation (Stage 1) -> Connected Execution Pipeline (Stage 2)"]
  Sim --> Shell
```

---

## Server API Routes

All CoinGecko, Jupiter, and Solana RPC calls run server-side with pubkey validation, bounded TTL caches, rate limiting, and clean fallbacks (`COINGECKO_API_KEY` never reaches the browser):

| Route | Purpose |
| :--- | :--- |
| `GET /api/health` | Zero-upstream health probe returning `{ ok: true, timestamp }` |
| `GET /api/pools` | CoinGecko Pro `/onchain/pools/megafilter`, trending & search + `classifyPoolHygiene` |
| `GET /api/terminal/candles` | Multi-timeframe OHLCV (`1m`–`1d`) with `before` pagination for historical scrollback |
| `GET /api/terminal/pool-full` | Live DEX telemetry merged with CoinGecko coin overview |
| `GET /api/terminal/trades-holders` | CoinGecko Pro `/tokens/{mint}/top_holders` (RPC fallback), trades tape & cross-DEX pools |
| `GET /api/terminal/markets` | Solana ecosystem, RWA & meme screener |
| `GET /api/terminal/compare` & `cross-intel` | Multi-token RSI-14 comparison (`/compare`) and whale/catalyst radar (`/whale`) |
| `GET /api/terminal/tick` | Coalesced 1s Jupiter price ticks with honest CoinGecko/GeckoTerminal source attribution |
| `GET /api/solana-intel` | Multi-RPC `getAccountInfo` (SPL & Token-2022), `getTokenLargestAccounts` & 6-check safety evaluation |
| `GET /api/solana-wallet` | Live SPL + Token-2022 balances, `.sol` SNS resolution (`toly.sol`) & batch USD valuation (`no-store`) |
| `GET /api/jupiter-quote` & `POST /api/jupiter-swap` | Multi-hop Jupiter quotes, server-side impersonation guard & unsigned `VersionedTransaction` |
| `POST /api/jupiter-simulate`, `POST /api/protocol-simulate`, `POST /api/protocol-tx`, `POST /api/solana-send` & `GET /api/solana-confirm` | Full-size Mainnet BPF `simulateTransaction`, real 6-protocol `VersionedTransaction` builders (`Jupiter`, `Jito`, `Kamino`, `Orca`, `Raydium`, `Meteora`), signed TX broadcast & `getSignatureStatuses` finality polling |
| `POST /api/whiteboard-plan` & `POST /api/quant` | Deterministic + LLM strategy planner (`60s` serverless-safe) & AST math verifier |

---

## Quick Start

**Prerequisites:** Node.js `20+` and `pnpm 10+` (`pnpm@10.32.1`).

```bash
pnpm install
cp .env.example .env.local
pnpm dev
```

Open [http://localhost:3000](http://localhost:3000) (macOS with custom CA certs can use `pnpm run dev:mac-ca`).

### Environment Variables (`.env.example`)
All keys are optional for local evaluation — DaNeon falls back cleanly to public GeckoTerminal, public Solana Mainnet RPCs, and its built-in `$0` deterministic quant engine.

```bash
# CoinGecko Analyst Pro or Demo (supports tier: auto | pro | demo | public)
COINGECKO_API_KEY=
COINGECKO_API_TIER=

# Optional dedicated Solana Mainnet RPC (Helius / QuickNode / Alchemy)
SOLANA_RPC_URL=

# Optional OpenAI-compatible LLM (DeepSeek / OpenRouter / Gemini / Groq)
LLM_BASE_URL=
LLM_API_KEY=
LLM_MODEL=
LLM_THINKING=
```

---

## Deployment (Vercel · Docker · Render · Cloud Run)

- **Vercel**: Works out of the box with `pnpm build` (all route `maxDuration` limits are `<= 60s`).
- **Docker / Render / Cloud Run**: Includes a multi-stage `Dockerfile` (`NEXT_OUTPUT_STANDALONE=1`, non-root user, `HEALTHCHECK` targeting `/api/health`):

```bash
docker build -t daneon:latest .
docker run --rm -p 3000:3000 --env-file .env.local daneon:latest
```

---

## Verification & Test Suite

```bash
pnpm exec tsc --noEmit # Strict TypeScript check (0 errors)
pnpm run lint          # ESLint across full codebase (0 errors, 0 warnings)
pnpm test              # Vitest: 31 suites, 281/281 deterministic tests
pnpm run build         # Production Next.js 16 Turbopack build (24/24 routes)
```

---

## Attribution

- Market data, pools, 90d OHLCV candles, and top holders powered by **[CoinGecko API](https://www.coingecko.com/en/api/)** and **[GeckoTerminal](https://www.geckoterminal.com/)**.
- Routing and on-chain execution powered by **[Jupiter Swap API v1](https://station.jup.ag/)** and **Solana Mainnet JSON-RPC** across **Orca**, **Raydium**, **Meteora**, **Kamino**, and **Jito**.
