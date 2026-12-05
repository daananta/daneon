# DaNeon `[10 Ne]`

**Unified Spatial Quant Whiteboard, Expandable CoinGecko/TradingView Terminal & True Dynamic Generative-UI Lab on Solana**

> Built for **Long Tail: a CoinGecko API Hackathon on Solana** — *Track: Trading & Financial Markets*

---

## Why DaNeon Is Different

Most crypto tools trap traders between rigid single-token terminals and text-only chatbots that hallucinate math. **DaNeon `[10 Ne]`** fuses live CoinGecko Analyst Pro market intelligence, direct Solana Mainnet RPC bytecode auditing, Jupiter v1 execution, and a deterministic **Dynamic Generative UI Micro-App Engine** inside one unified spatial canvas:

1. **One Unified Spatial Whiteboard (`Compact Card ↔ Full CoinGecko Pro Window ↔ Mouse-Wheel Zoom-Out Shrink`):** Drop multiple Solana tokens side-by-side onto an infinite `@xyflow/react` + Dagre whiteboard as live candlestick mini-chart cards (`pool-root`), branch What-If scenarios (`Tight LP` vs `Wide LP`), click `⤢` to expand any card into a full **TradingView `lightweight-charts`** + CoinGecko Analyst Pro terminal, and scroll down on the chart/header (or press `Esc`) to shrink straight back to the panoramic Whiteboard — with zero overlap above the compact floating command dock.
2. **True Dynamic Generative UI (`genui-app`) + Google A2UI v1.0:** Instead of hardcoded dashboard tabs or LLM-guessed numbers, **DeepSeek V4.1 Flash (`deepseek-flash`)** executes live CoinGecko Pro, Solana RPC, and Jupiter ReAct tools first, then synthesizes brand-new interactive **Micro-Apps** on the fly — complete with custom sliders/toggles, a **zero-`eval` safe recursive-descent formula AST engine** bound to 16 live CoinGecko market variables, color-coded KPIs, liquidation alerts & gauges, multi-row scenario matrices, and interactive payoff charts — and supports **in-place evolution (`update_genui`)** on follow-up prompts (*e.g., adding a slippage slider or VND payout column without wiping the board*).
3. **Deep Solana-Native Execution & Custody Intelligence:** Direct Solana Mainnet JSON-RPC `jsonParsed` decoding (`SPL Token` vs `Token-2022` `permanentDelegate`, `transferFeeConfig`, `mintAuthority`, `freezeAuthority`), a live **Mainnet Wallet Portfolio Inspector** (`Phantom` / `Solflare` / `Backpack` + 1-click watch addresses that feed real holdings straight into an AI Micro-App), and live **Jupiter v1** multi-hop routing + unsigned `VersionedTransaction` swap preparation.

---

## Live Production Screenshots

### 1. Unified Spatial Whiteboard & Dynamic AI Micro-App
*Live `SOL/USDC` candlestick card chained to an AI-synthesized `genui-app` Micro-App with inline sliders, live KPIs, mini payoff curve, stacked Right Inspector, and 1-click Judge Demo Flows.*

![Unified Spatial Whiteboard & AI Micro-App](public/screenshots/03-whiteboard-genui.png)

### 2. Style 2 Maximized Dynamic AI Micro-App Window
*Expanded interactive Micro-App featuring custom sliders, adaptive KPI grid, liquidation risk gauge & alert banners, multi-row Scenario Matrix Table (including VND conversion), interactive Recharts payoff curve, collapsible Live Formula Audit, and zero-overlap compact Chat Dock.*

![Style 2 Maximized Dynamic AI Micro-App Window](public/screenshots/04-maximized-genui-app.png)

### 3. Style 2 Maximized TradingView & CoinGecko Terminal
*Full `lightweight-charts` OHLCV candlestick & volume chart (`1m`–`1d`), 5 CoinGecko tabs (`Transactions`, `Top Holders`, `Pools & Markets`, `About & Tokenomics`, `Solana Screener`), Token-2022 Safety X-Ray, and live Jupiter Swap widget — scroll down on the chart or header to shrink back to the Whiteboard.*

![Style 2 Maximized TradingView & CoinGecko Terminal](public/screenshots/01-maximized-terminal.png)

### 4. Live Solana Mainnet Wallet RPC Inspector
*Direct Solana Mainnet RPC `getBalance` + SPL & Token-2022 `getTokenAccountsByOwner` priced live via CoinGecko Pro `/simple/token_price/solana`, with 1-click `"Simulate Holdings in AI Micro-App"` launch.*

![Live Solana Mainnet Wallet RPC Inspector](public/screenshots/02-solana-wallet-rpc.png)

---

## System Architecture

```mermaid
flowchart LR
  User["Trader / Quant Researcher"] --> UI["Spatial Whiteboard & Terminal (Next.js 16 + React Flow + Dagre + lightweight-charts)"]
  UI --> A2UI["Google A2UI v1.0 Bridge (src/whiteboard/a2ui-bridge.ts)"]
  UI --> API["Next.js 16 Server Route Handlers (src/app/api/**)"]

  API --> CG["CoinGecko Analyst Pro API + Public GeckoTerminal Fallback"]
  API --> RPC["Solana Mainnet JSON-RPC (SPL / Token-2022 + Wallet Balances)"]
  API --> JUP["Jupiter Swap v1 API (Multi-Hop Quotes & Unsigned Swap Tx)"]
  API --> LLM["DeepSeek V4.1 Flash ReAct Agent (src/lib/agent-genui.ts)"]

  LLM --> Tools["4 Live Evidence Tools (Pools, On-Chain Risk, Jupiter Quote, 90d OHLCV Vol)"]
  Tools --> CG
  Tools --> RPC
  Tools --> JUP

  LLM --> Spec["Declarative GenUiAppSpec JSON (Inputs, Computed Vars, 6 Widget Types)"]
  Spec --> GenUI["Zero-eval Safe Formula AST Engine (src/lib/genui-engine.ts)"]
  CG --> GenUI
  CG --> Quant["Deterministic Quant Engine (src/lib/quant-pro.ts: 1,000-Path Block-Bootstrap MC, VaR/CVaR)"]

  GenUI --> UI
  Quant --> UI
  A2UI --> UI
```

---

## How CoinGecko API Is Used

All CoinGecko requests execute **server-side** through Next.js 16 Route Handlers (`x-cg-pro-api-key` is never sent to the browser), with per-resource in-memory TTL caching and automatic fallback to the public GeckoTerminal Solana Onchain API when no Pro key is configured (`COINGECKO_API_TIER=auto`).

| App Route / Module | CoinGecko / GeckoTerminal Upstream Endpoint(s) | Pro-Exclusive / Special Features | TTL Cache & Purpose |
| :--- | :--- | :--- | :--- |
| `src/lib/coingecko.ts` & `/api/pools` | `GET /onchain/pools/megafilter?networks=solana&sort=h24_volume_usd_desc&reserve_in_usd_min=50000`, `/onchain/networks/solana/trending_pools`, `/onchain/search/pools?network=solana` | **Pro-exclusive `/pools/megafilter`** for liquidity-screened Top Solana DEX pools (auto-falls back to `/networks/solana/pools`) | `60s` TTL — powers Pool Watchlist, presets (`top-solana`, `rwa`, `meme`), and Agent discovery |
| `src/lib/coingecko.ts` & `/api/ohlcv` | `GET /onchain/networks/solana/pools/{pool}/ohlcv/day?aggregate=1&limit=90&currency=usd` | Full 90-day daily USD OHLCV history | `120s` TTL — feeds 90d volatility `σ`, Block-Bootstrap Monte Carlo (`quant-pro.ts`), and RWA Basket backtests |
| `src/lib/coingecko.ts` & `/api/token-intel` | `GET /onchain/networks/solana/tokens/{mint}/info` + `/onchain/networks/solana/pools/{pool}/trades` | GT trust score, verification, honeypot flags, categories, whale & anomalous trade tape | `120s` TTL — combined with Solana RPC Mint/Freeze/Token-2022 bytecode audit |
| `/api/terminal/candles` | `GET /onchain/networks/solana/pools/{pool}/ohlcv/{minute\|hour\|day}?aggregate={1\|5\|15\|1\|4\|1}` | Live multi-timeframe OHLCV (`1m`, `5m`, `15m`, `1h`, `4h`, `1d`) | `30s–120s` TTL — renders interactive TradingView `lightweight-charts` candlesticks & mini-chart cards |
| `/api/terminal/pool-full` | `GET /onchain/networks/solana/pools/{pool}?include=base_token,quote_token,dex` + `GET /coins/{id}?localization=false&tickers=false&market_data=true` | Merges live DEX pool telemetry (reserve, FDV, multi-window txns/vol) with CoinGecko Coin Overview (ATH/ATL, rank, description, links) | `30s` pool / `60s` coin overview TTL — powers `About & Tokenomics` tab & right-hand terminal stats |
| `/api/terminal/trades-holders` | `GET /onchain/networks/solana/tokens/{mint}/top_holders?holders=40`, `/pools/{pool}/trades`, `/tokens/{mint}/pools` | **Pro-exclusive `/tokens/{mint}/top_holders`** (falls back cleanly to Solana RPC `getTokenLargestAccounts`) | `30s` trades / `90s` holders & related pools TTL — powers `Transactions`, `Top Holders`, and `Pools & Markets` tabs |
| `/api/terminal/markets` | `GET /coins/markets?vs_currency=usd&category=solana-ecosystem&per_page=40&sparkline=true&price_change_percentage=1h,24h,7d` | Live Solana Ecosystem, RWA & Meme market screener with embedded 7-day sparklines | `60s` TTL — powers the `Solana Screener` tab |
| `src/lib/solana-wallet-rpc.ts` & `/api/solana-wallet` | `GET /simple/token_price/solana?contract_addresses=...`, `/onchain/simple/networks/solana/token_price/{mints}`, `/onchain/networks/solana/tokens/multi/{mints}` | **Pro batch `/simple/token_price/solana`** + Onchain token price & unknown-mint metadata enrichment | `30s` TTL — prices live SPL & Token-2022 mainnet wallet holdings in USD |

---

## How Solana Is Used

DaNeon integrates directly with **Solana Mainnet** at the account, token-extension, wallet, and DEX execution layers:

- **Direct Solana Mainnet JSON-RPC Bytecode Auditing (`src/lib/solana-onchain.ts`, `/api/solana-intel`):**
  - Calls `getAccountInfo` (`encoding: "jsonParsed"`) directly on any Solana mint to classify `SPL Token` (`TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA`) vs **Token-2022** (`TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb`), auditing `mintAuthority`, `freezeAuthority`, and Token-2022 extensions including **`permanentDelegate`** (critical for tokenized equities/RWAs like `NVDAx` or `PYUSD`) and **`transferFeeConfig`**.
  - Calls `getTokenLargestAccounts` to compute real on-chain top-holder concentration alongside CoinGecko Pro's `/top_holders` and `gt_score`.
- **Live Mainnet Wallet Portfolio Inspector (`src/lib/solana-wallet-rpc.ts`, `/api/solana-wallet`, `WalletConnectPopover.tsx`):**
  - Supports browser wallet connection (**Phantom**, **Solflare**, **Backpack**) plus an instant **Mainnet Watch Address** inspector (with 1-click verified mainnet demo wallets like `toly.sol` and `Binance Solana Vault`).
  - Executes parallel `getBalance` + dual `getTokenAccountsByOwner` queries across both `SPL Token` and `Token-2022` programs, aggregates holdings per mint, prices them live via CoinGecko Pro, and lets users launch **`Simulate Holdings in AI Micro-App`** in one click.
- **Jupiter v1 Live Multi-Hop Routing & Unsigned Swap Preparation (`/api/jupiter-quote`, `/api/jupiter-swap`):**
  - Queries `https://lite-api.jup.ag/swap/v1/quote` to compare real multi-hop Jupiter price impact and route hops against single-pool constant-product AMM slippage.
  - Builds unsigned Solana `VersionedTransaction` payloads via `https://lite-api.jup.ag/swap/v1/swap` (`wrapAndUnwrapSol: true`, `dynamicComputeUnitLimit: true`, `prioritizationFeeLamports: "auto"`) for client-side wallet signing — private keys never touch the server.
- **Solana-Specific LP Risk Modeling (`SOL-LP` Compounding Drawdown):**
  - Models the compound risk unique to SOL-paired pools (e.g., `TOKEN/SOL` on Raydium/Orca/Meteora) where a SOL crash simultaneously slashes quote-asset USD value and accelerates CLMM out-of-range impermanent loss, contrasting unhedged exposure against PAXG/USDC hedge shifts.

---

## How True Dynamic Generative UI & Google A2UI v1.0 Work

### Strict Quant / LLM Separation (Zero Hallucinated Math)
1. **Evidence-First ReAct Gathering (`src/lib/agent-genui.ts`):** When a user asks a bespoke question in English or Vietnamese (*e.g., borrowing USDC against 80 SOL, deploying CLMM LP, withdrawing $200/mo living expenses, and computing liquidation price + 90d VND PnL*), DeepSeek V4.1 Flash invokes up to 4 live server tools (`search_coingecko_pools`, `inspect_token_and_onchain_risk`, `check_jupiter_execution`, `analyze_ohlcv_volatility_90d`) before proposing any UI.
2. **Declarative Micro-App Synthesis (`GenUiAppSpec`):** The LLM never hardcodes calculated outcomes. Instead, it outputs a Zod-validated declarative JSON specification (`inputs`, `computed`, and up to 6 widget primitives: `kpi-grid`, `alert`, `gauge`, `scenario-table`, `chart`, `breakdown`) using declarative math formulas. If `evaluateGenUiApp` flags any formula issue, the agent runs an automatic repair turn so shipped Micro-Apps land with **0 formula errors**.
3. **Zero-`eval` Safe Formula AST Engine (`src/lib/genui-engine.ts`):**
   - Custom recursive-descent tokenizer, parser, and AST evaluator (zero `eval`, zero `new Function`).
   - Enforces security guardrails: rejects `.`, quotes, `;`, assignment `=`, and forbidden identifiers (`constructor`, `prototype`, `window`, `globalThis`, `process`), enforces a **300-token cap** and **40-level AST depth cap**, returns `0` on div/mod-by-0, and sanitizes all outputs to finite numbers.
   - Exposes **14 safe math/finance built-ins** (`min`, `max`, `abs`, `sqrt`, `pow`, `round`, `floor`, `ceil`, `log`, `exp`, `clamp`, `if`, `pct`, `safeDiv`) and **16 live CoinGecko market variables** (`spotPrice`, `price`, `tvl`, `reserveUsd`, `vol24h`, `volume24hUsd`, `feeBps`, `feeRate`, `baseApr`, `change24h`, `fdv`, `marketCap`, `sigmaAnnual`, `high30d`, `low30d`, `usdToVnd`).
   - Re-evaluates `computed` variables inside every `scenario-table` row and every `chart` sweep point so dragging any slider updates KPIs, risk alerts, gauges, matrices, and curves instantaneously at 60fps.
   - Supports **in-place evolution (`action: "update_genui"`)**: follow-up prompts inspect the active `genUiApp` JSON on the board and upgrade it in place while preserving compatible user slider values.
4. **Seeded Quantitative Engine (`src/lib/quant-pro.ts`):** Powers CLMM & RWA analytical cards with deterministic `mulberry32` PRNG, **1,000-path circular block-bootstrap Monte Carlo** over real 90-day CoinGecko log-returns (preserving fat tails & volatility clustering), exact Uniswap v3 / CLMM position valuation, 95% VaR/CVaR, Sharpe/Sortino, and multi-asset correlation matrices.
5. **Google A2UI v1.0 Protocol Bridge (`src/whiteboard/a2ui-bridge.ts`):** Translates the live Whiteboard DAG into spec-compliant Google A2UI v1.0 messages (`createSurface`, `updateDataModel` at `/nodes/<id>` and `/edges`, and `updateComponents` with `@path` bindings and strict UAX #31 ASCII identifiers), inspectable live in the Right Inspector's `Saved & A2UI` tab and downloadable via `Export`.

---

## Quick Start, Environment & Testing

### Prerequisites
- **Node.js 20+** and **pnpm 10+** (`pnpm@10.32.1`)

### 1. Install & Configure Environment
```bash
pnpm install
cp .env.example .env.local
```

Configure `.env.local` (already gitignored — **never commit `.env.local` or real API keys**):

```bash
# CoinGecko Analyst Pro API (optional: leave blank to run live on public GeckoTerminal Onchain API)
COINGECKO_API_KEY=
COINGECKO_API_TIER=auto

# Optional dedicated Solana Mainnet RPC (defaults to https://api.mainnet-beta.solana.com)
SOLANA_RPC_URL=

# OpenAI-compatible LLM for Dynamic GenUI synthesis (leave blank for built-in $0 local fallback)
LLM_BASE_URL=https://api.deepseek.com/v1
LLM_API_KEY=
LLM_MODEL=deepseek-flash
LLM_THINKING=disabled
```

### 2. Run Locally
```bash
pnpm dev
```
Open [http://localhost:3000](http://localhost:3000). Try the **Demo Flows ▾** menu in the top-left whiteboard toolbar or click **Connect Wallet** -> **toly.sol** to test live Solana Mainnet RPC + CoinGecko Pro + Dynamic GenUI immediately.

### 3. Tests, Lint & Production Build
```bash
pnpm test              # Vitest unit suite: 36/36 tests (genui-engine, quant-pro, a2ui-bridge)
pnpm run lint          # ESLint across the full codebase
pnpm exec tsc --noEmit # Strict TypeScript type-check
pnpm run build         # Production Next.js 16 build
pnpm run start         # Run production server
```

| Test Suite | Coverage |
| :--- | :--- |
| `src/lib/__tests__/genui-engine.test.ts` (14 tests) | Safe recursive-descent AST evaluator, security blocks, token/depth limits, LLM normalization, 8 `en-US` formats (incl. VND), per-row/per-point `computed` sweeps, `update_genui` value carry-over, fallback specs, and null-pool resilience |
| `src/lib/__tests__/quant-pro.test.ts` (16 tests) | Seeded `mulberry32` PRNG, exact CLMM valuation, 1,000-path block-bootstrap Monte Carlo, multi-asset timestamp alignment, VaR/CVaR, correlation matrix, and `/api/quant` validation |
| `src/lib/__tests__/a2ui-bridge.test.ts` (6 tests) | Google A2UI v1.0 `createSurface`/`updateDataModel`/`updateComponents` serialization, UAX #31 ID sanitization & collision deduplication, `genui-app`/`custom-calc`/`pool-root` bindings, and Dagre bounding-box non-overlap (`LR` & `TB`) |

---

## Attribution

Powered by live market, DEX pool, OHLCV, holder, and token intelligence from **[CoinGecko API](https://www.coingecko.com/en/api/)** and **[GeckoTerminal](https://www.geckoterminal.com/)**.
Solana on-chain execution quotes and swap routing powered by **Jupiter Swap API v1** and **Solana Mainnet JSON-RPC**.
