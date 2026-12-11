# DaNeon

**Solana Long-Tail Trading & DeFi Execution Terminal — Live CoinGecko Pro Telemetry, 2D Cashflow DAG & Real 6-Protocol Mainnet Signing**

> Built for **Long Tail: A CoinGecko API Hackathon on Solana** — *Track: Trading & Financial Markets*

### Submission Links

- **Live Demo URL:** `[TBD — add deployed production URL]`
- **Demo Video (≤3 min):** `[TBD — add demo video URL]`
- **Verified Solana Mainnet Solscan TXs:** `[TBD — add Solscan Mainnet TX links]`

---

## What DaNeon Solves

Evaluating long-tail Solana tokens, concentrated liquidity (CLMM) ranges, lending health factors, and Token-2022 risks normally requires juggling pool explorers, security checkers, DEX routers, and ad-hoc spreadsheets. **DaNeon** unifies live CoinGecko Pro market depth, Solana Mainnet RPC verification, deterministic zero-`eval` DeFi modeling, and real Mainnet transaction builders in one bilingual (`EN | VI`, defaulting cleanly to `EN`) trading workbench:

- **Typed Strategy IR Compiler & Asset/Custody Lowering Pass:** A 1-call LLM translator emits a strict Zod `StrategyIR` (`src/lib/strategy-ir/`, zero math strings, zero regexes) compiled deterministically into exact zero-double-count accounting (`NetEquity = Σ Assets − Σ Debts`), `IL <= 0` CLMM V3 math, and on-chain-valid execution sequences via `lowering.ts` (auto-inserting `Withdraw`, `Remove LP`, and `Jupiter Swap` whenever `(asset, custody)` transitions require it).
- **Trader-First 2D Cashflow DAG & 0ms Locale SSOT:** Multi-protocol workflows (`Jito → Kamino → Jupiter → Orca / Raydium / Meteora`) render as a Dagre-laid-out 2D SVG graph with 3 semantic edge layers (**Cashflow** with explicit token labels, **Conditional**, and **Protect LTV** / **Loop** back-edges), synchronized with `0ms` sliders and instant `0ms` `EN ↔ VI` re-compilation directly from `StrategyIR` while preserving slider values.
- **Protocol & Economic Invariant Guard + Zero-`eval` AST Verifier:** `economic-guard.ts` automatically flags same-protocol same-asset Obligation conflicts and negative carry (`-(borrowApr - supplyApr)%/yr`), paired with a recursive-descent zero-`eval` AST physics guard (`ast-guard.ts`, `src/lib/genui-engine.ts`) enforcing `0 NaN`, `0 div0`, slider bounds, and Jensen's Inequality (`IL <= 0`).
- **Inspect-to-Edit:** DevTools-style hover framing lets traders click any KPI card, chart, slider, or shock table cell to apply instant `0ms` local AST patches (e.g., adding `-40%` / `+80%` shock rows, renaming labels, or adjusting bounds) or surgical pinned AI edits with undo/redo history.
- **Real 6-Protocol Mainnet TX Execution:** Builds unsigned `VersionedTransaction` payloads across **Jupiter v6**, **Jito Stake Pool**, **Kamino Lend**, **Orca Whirlpool**, **Raydium CLMM**, and **Meteora DLMM**, gated by full-size Mainnet BPF `simulateTransaction` dry-runs and `getSignatureStatuses` finality polling.
- **Zero Mock / Zero Synthetic Data:** All pool prices, 90-day backtest candles, top holders, and on-chain safety checks come strictly from live CoinGecko Pro / GeckoTerminal APIs and Solana Mainnet RPCs. Upstream failures serve only stale-while-revalidate cached real snapshots or honest empty states—never hardcoded prices or synthetic sine-wave candles.

---

## How DaNeon Uses CoinGecko API

All CoinGecko calls execute server-side (`COINGECKO_API_KEY` never reaches the browser) with tier auto-detection (`Analyst Pro` → `Demo` → `Public GeckoTerminal`), bounded TTL caches, and **zero mock or synthetic fallback series**:

| CoinGecko Pro / Onchain Endpoint | Server Route / Module | Purpose in DaNeon |
| :--- | :--- | :--- |
| `GET /onchain/pools/megafilter?networks=solana` (fallback `/networks/solana/pools`) | `GET /api/pools`, `src/lib/coingecko.ts` | Live Solana DEX screener ranked active-first with `classifyPoolHygiene` (filters wash-trade, spoofed-TVL, dead-rug, homograph spoofs) |
| `GET /onchain/search/pools?query=...&network=solana` | `GET /api/pools`, `src/lib/coingecko.ts` | Live search across long-tail Solana tokens and tokenized RWAs (`PAXG`, `NVDAx`) |
| `GET /onchain/networks/solana/trending_pools` | `GET /api/pools`, `src/lib/coingecko.ts` | Long-tail & trending Solana pool discovery |
| `GET /onchain/networks/solana/pools/{pool}/ohlcv/day?aggregate=1&limit=90` | `src/lib/coingecko.ts`, `POST /api/quant`, `POST /api/whiteboard-plan` | Real 90-day daily OHLCV candles for closed-form CLMM LP vs. HODL backtesting, volatility (`σ`), and Monte Carlo block-bootstrap |
| `GET /onchain/networks/solana/pools/{pool}/ohlcv/hour?aggregate=4&limit=90` | `src/lib/coingecko.ts` | Real 4-hour candle fallback for newly launched long-tail pools (`<3` daily bars); returns `[]` + honest UI notice if insufficient real history |
| `GET /onchain/networks/solana/pools/{pool}/ohlcv/{minute\|hour\|day}` | `GET /api/terminal/candles`, `cross-intel`, `compare` | Multi-timeframe charting (`1m`–`1D`) with `before` scrollback pagination, RSI-14, SMA/EMA, Bollinger, VWAP |
| `GET /onchain/networks/solana/pools/{pool}` & `/trades` | `GET /api/terminal/pool-full`, `trades-holders`, `tick`, `protocol-simulate` | Live pool depth, real-time trade tape, whale buy/sell share, and anomalous swap flags |
| `GET /onchain/networks/solana/tokens/{mint}/info` & `/pools` | `GET /api/terminal/pool-full`, `trades-holders`, `POST /api/jupiter-swap` | GeckoTerminal trust score (`gt_score`), honeypot/authority metadata, cross-DEX liquidity discovery |
| `GET /onchain/networks/solana/tokens/{mint}/top_holders?holders=40` | `GET /api/terminal/trades-holders` | Top-40 holder distribution & whale concentration audit (Solana RPC `getTokenLargestAccounts` fallback) |
| `GET /onchain/simple/networks/solana/token_price/{mints}` & `/tokens/multi/{mints}` | `src/lib/solana-wallet-rpc.ts` | Batch live USD valuation & metadata for arbitrary SPL + Token-2022 wallet holdings (e.g., `toly.sol`) |
| `GET /coins/markets?vs_currency=usd&category=...` | `GET /api/terminal/markets`, `compare` | Solana ecosystem, RWA, and long-tail market screener and multi-asset comparison |

---

## How DaNeon Integrates Solana

| Solana Integration | Mainnet Program ID / RPC Method | Route / Module & Capabilities |
| :--- | :--- | :--- |
| **Jupiter v6 Aggregator** | `JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4` | Multi-hop Swap API v1 quotes, percentage-slider Buy/Sell ticket (`0%–100%`), custom slippage/priority/Jito MEV tips, server-side impersonation guard (`403`), TOCTOU route drift check, unsigned `VersionedTransaction` (`/api/jupiter-quote`, `/api/jupiter-swap`, `/api/jupiter-simulate`) |
| **Jito Liquid Staking** | `SPoo1Ku8WFXoNDMHPsrGSTSG1Y47rzgn41SLUNakuHy` | Real `@solana/spl-stake-pool` deposit/withdraw (`SOL ↔ jitoSOL`) transaction builder & BPF simulation (`src/lib/protocol-tx/jito.ts`) |
| **Kamino Lend** | `KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD` | Real `@kamino-finance/klend-sdk` supply, collateralized borrow, and debt repay transactions (`src/lib/protocol-tx/kamino.ts`) |
| **Orca Whirlpool CLMM** | `whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc` | Real `@orca-so/whirlpools-sdk` concentrated liquidity deposit/withdraw preview & unsigned TX builder (`src/lib/protocol-tx/clmm.ts`) |
| **Raydium CLMM** | `CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK` | Real `@raydium-io/raydium-sdk-v2` concentrated liquidity pool state & deposit TX builder (`src/lib/protocol-tx/clmm.ts`) |
| **Meteora DLMM** | `LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo` | Real `@meteora-ag/dlmm` dynamic bin liquidity position builder (`src/lib/protocol-tx/clmm.ts`) |
| **Token-2022 6-Check Guard** | `TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb` (`getAccountInfo`, `getTokenLargestAccounts`) | Inspects Mint/Freeze authorities, `PermanentDelegate`, `TransferHook`, `TransferFee`, `Paused`, Top-10 concentration, homograph spoofing, and live Jupiter exit slippage (`GET /api/solana-intel`) |
| **Full-Size BPF `simulateTransaction`** | Solana Mainnet JSON-RPC `simulateTransaction` | Dry-runs exact serialized `VersionedTransaction` before wallet signing, extracting real invoked CPI program IDs, compute units (`CU`), slot, and logs (`POST /api/jupiter-simulate`, `POST /api/protocol-simulate`, `POST /api/protocol-tx`) |
| **On-Chain `.sol` SNS Resolution** | `namesLPneVptA9Z5rqUDD9tMTWEJwofgaYwp8cawRkX` (`getAccountInfo` NameRegistry PDA) | Resolves arbitrary `.sol` domains (e.g., `toly.sol`) directly on-chain + scans all SPL & Token-2022 balances (`GET /api/solana-wallet`) |
| **Mainnet Broadcast & Finality Polling** | `sendRawTransaction`, `getSignatureStatuses` | Broadcasts wallet-signed transactions (`POST /api/solana-send`) and polls Mainnet `processed → confirmed → finalized` status & blockhash expiry (`GET /api/solana-confirm`) |

---

## Screenshots (EN · 1440×900)

### 1. Main `SOL/USDC` Terminal, Live CoinGecko Depth & Percentage-Slider Swap
![DaNeon SOL/USDC Terminal and Percentage-Slider Swap](public/screenshots/01-terminal-sol-swap.png)

### 2. 2D Cashflow DAG (`Jito → Kamino 40% LTV → Jupiter 50/50 → Orca ±15% LP`) & 0ms Sliders
![DaNeon 2D Cashflow DAG and 0ms Parameter Rail](public/screenshots/02-2d-cashflow-dag.png)

### 3. Real 90-Day CoinGecko Historical Backtest (`SOL/USDC ±15% CLMM LP vs HODL`)
![DaNeon 90-Day Real CoinGecko Historical Backtest](public/screenshots/03-backtest-90d.png)

### 4. Inspect-to-Edit (Click Any Block for 0ms AST or Surgical AI Edits)
![DaNeon Inspect-to-Edit Inline Block Patching](public/screenshots/04-inspect-to-edit.png)

### 5. Mainnet `.sol` Wallet Audit & Defensive Rebalance (`toly.sol` · Token-2022 + `PAXG`/`USDC`)
![DaNeon Mainnet toly.sol Wallet Audit and Rebalance](public/screenshots/05-portfolio-mainnet-wallet.png)

---

## Architecture

```mermaid
flowchart LR
  User["Solana Trader"] --> Shell["Dockview Workbench (Chart · Swap · Portfolio · 2D DAG · Assistant)"]
  Shell --> State["Zustand + React Query + Idle-Paused 1s Tick Hub"]
  Shell --> API["Next.js 16 Route Handlers (/api/* · Rate-Limited & Pubkey-Validated)"]

  API --> CG["CoinGecko Pro / Onchain & GeckoTerminal API (Zero Mock)"]
  API --> RPC["Multi-RPC Solana Mainnet (Token-2022, .sol SNS, simulateTransaction)"]
  API --> TX["6-Protocol TX Builders (Jupiter · Jito · Kamino · Orca · Raydium · Meteora)"]
  API --> Planner["1-Call LLM → Typed Strategy IR (Zod Strict, 0 Regex)"]

  Planner --> Verifier["Deterministic Compiler · Asset/Custody Lowering · Economic & AST Guards"]
  Verifier --> Stage1["Stage 1: 0ms Sliders, 0ms EN↔VI & Inspect-to-Edit"]
  Stage1 --> Stage2["Stage 2: Semantic 2D Cashflow DAG & Mainnet Execution"]
  Stage2 --> Shell
```

---

## Quick Start & Deployment

**Prerequisites:** Node.js `20+` (or `22`) and `pnpm@10.32.1`.

```bash
pnpm install
cp .env.example .env.local
pnpm dev
```

Open [http://localhost:3000](http://localhost:3000) (on macOS with custom corporate/system CA certs, use `pnpm run dev:mac-ca`).

### Environment Variables (`.env.example`)

All keys are optional for local evaluation—DaNeon falls back cleanly to public GeckoTerminal Solana endpoints, public Solana Mainnet RPCs, and its built-in `$0` deterministic quant fast-paths.

```bash
COINGECKO_API_KEY=          # Optional: CoinGecko Analyst Pro or Demo key
COINGECKO_API_TIER=         # auto | pro | demo | public
SOLANA_RPC_URL=             # Optional: dedicated Mainnet RPC (Helius / QuickNode / Alchemy)
LLM_BASE_URL=               # Optional: OpenAI-compatible LLM endpoint (DeepSeek / OpenRouter / Gemini / Groq)
LLM_API_KEY=                # Optional: leave blank for $0 deterministic fast-path engine
LLM_MODEL=
LLM_THINKING=               # Optional: "disabled" for low-latency non-thinking responses
TRUST_PROXY_PLATFORM=       # Optional for Docker/VPS behind reverse proxy: proxy | cloudflare | vercel | fly | cloudrun
```

### Production Deployment (Docker / Fly.io / Railway / VPS / Vercel)

- Multi-stage non-root `Dockerfile` builds a slim Next.js 16 standalone bundle (`NEXT_OUTPUT_STANDALONE=1`), `serverExternalPackages` isolates all 6 Solana protocol SDKs, all serverless routes enforce `maxDuration <= 60s`, and `HEALTHCHECK` probes `GET /api/health`.

```bash
docker build -t daneon:latest .
docker run --rm -p 3000:3000 --env-file .env.local -e TRUST_PROXY_PLATFORM=proxy daneon:latest
```

---

## Verification & Quality Gates

```bash
pnpm exec tsc --noEmit  # Strict TypeScript check (0 errors)
pnpm run lint           # ESLint across full codebase (0 errors, 0 warnings)
pnpm test               # Vitest: 39 test files, 316 tests (37 fast-check properties · 4,640 runs)
pnpm run build          # Production Next.js 16 Turbopack build (24/24 routes)
```

---

## Attribution

- Live Solana pool discovery, 90-day OHLCV candles, top holders, and multi-token pricing powered by **[CoinGecko API](https://www.coingecko.com/en/api/)** and **[GeckoTerminal](https://www.geckoterminal.com/)**.
- Swaps, pre-flight BPF simulation, and on-chain execution powered by **[Jupiter Swap API v1](https://station.jup.ag/)** and **Solana Mainnet JSON-RPC** across **Jito**, **Kamino**, **Orca**, **Raydium**, and **Meteora**.
