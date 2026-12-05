# DaNeon `[10 Ne]`

**Dual-Mode Solana Quantitative Terminal (Dockview Pro Tiling + White Spatial Whiteboard) & True Dynamic Generative-UI Lab**

> Built for **Long Tail: a CoinGecko API Hackathon on Solana** — *Track: Trading & Financial Markets*

---

## Why DaNeon Is Different

Most crypto apps force traders to choose between rigid single-token terminals, noisy low-contrast canvases, or text-only chatbots that hallucinate numbers. **DaNeon `[10 Ne]`** unifies live CoinGecko Analyst Pro market data, direct Solana Mainnet RPC bytecode auditing, Jupiter v1 execution, and a deterministic **Dynamic Generative UI Micro-App Engine** inside a clean dual-mode desktop workbench (`VI | EN` bilingual, Vietnamese default):

1. **Dual-Mode Architecture (`Lưới` / Grid ↔ `Bảng` / Board):**
   - **Primary Mode — `Lưới` / Grid (Dockview Tiling Dashboard):** Opens immediately at **100% zoom** into a readable 3-pane Solana terminal (**TradingView `lightweight-charts` Chart**, **Order-Flow & Jupiter Live Swap**, and **Transactions / Holders / Markets / Screener**). Drag any tab to split, stack, resize, or add Compare/Whale/GenUI panes; press `⌘S` to persist both the Dockview tiling layout JSON and Board graph under named workspaces.
   - **Secondary Mode — `Bảng` / Board (White Spatial Whiteboard):** Flip cleanly to a crisp white React Flow canvas (`#ffffff` + subtle slate dot-grid) where dark obsidian trading cards sit with neutral 1px borders, 4-corner `<NodeResizer />` handles with persisted custom dimensions, 2 clean visual states (Full Interactive ↔ Compact Overview), zoom-compensated `>=24px` controls even below 50% zoom, and parallel What-If strategy branching.
2. **True Dynamic Generative UI (`genui-app`) + Zero-Latency Slash Commands (`⌘K` / `/`):**
   - Instant `/` slash commands (`/compare $SOL $ETH $JUP`, `/ai-meme`, `/compare rwa`, `/whale $SOL`, `/save`, `/load`, `/reset`) and natural-language fast-paths mount live multi-token comparison grids (3 ticking mini-charts + RSI-14 + Top-10 Holders) and whale spike radars in milliseconds.
   - For bespoke multi-constraint financial scenarios (*leverage/borrow carry + liquidation price + living expenses + VND conversion, DCA dip ladders, or connected wallet stress tests*), **DeepSeek V4.1 Flash (`deepseek-flash`)** queries live CoinGecko Pro, Solana RPC, and Jupiter tools first, then synthesizes a brand-new declarative interactive **Micro-App** executed by a **zero-`eval` recursive-descent formula AST engine** — supporting **in-place evolution (`update_genui`)** on follow-up prompts.
3. **Deep Solana-Native Custody & Execution Intelligence:**
   - Direct Solana Mainnet JSON-RPC `jsonParsed` decoding (`SPL Token` vs `Token-2022` `permanentDelegate`, `transferFeeConfig`, `mintAuthority`, `freezeAuthority`), live **Mainnet Wallet Portfolio Inspector** (`Phantom` / `Solflare` / `Backpack` + 1-click watch addresses feeding real holdings into an AI Micro-App), and live **Jupiter v1** multi-hop routing + unsigned `VersionedTransaction` swap preparation.

---

## Live Production Screenshots

### 1. Default 3-Pane Dockview Tiling Dashboard (`Lưới` / Grid at 100% Zoom)
*Readable 3-pane default Solana terminal (`SOL / USDC` TradingView candlestick chart, live Order-Flow & Jupiter Swap, and 5-tab CoinGecko Transactions/Holders/Markets drawer), clean single-row 44px top bar, consolidated `ⓘ` Data Sources popover, and collapsible Right Sidebar (`AI` | `Lưu`).*

![Default 3-Pane Dockview Trading Dashboard](public/screenshots/01-dockview-dashboard.png)

### 2. Zero-Latency Slash Commands & Live Multi-Token Compare Tab (`/compare $SOL $ETH $JUP`)
*Radix Portal + `cmdk` command palette (`⌘K` sortable market table + `/` slash commands with reliable click-outside dismissal) spawning a live side-by-side multi-token comparison tab with ticking mini-charts, Wilder RSI-14, Vol/TVL, Top-10 Holders, and verifiable source links.*

![Live Multi-Token Compare Tab via Slash Command](public/screenshots/02-compare-command-bar.png)

### 3. Crisp White Spatial Whiteboard (`Bảng` / Board View)
*Clean white `#ffffff` React Flow canvas with subtle slate dot-grid, elevated dark trading cards with neutral 1px borders (zero category neon glow), 4-corner `<NodeResizer />` drag handles, zoom-compensated controls, and What-If strategy branching.*

![Crisp White Spatial Whiteboard View](public/screenshots/03-white-board-view.png)

---

## System Architecture

```mermaid
flowchart LR
  User["Trader / Quant Researcher"] --> Shell["Dual-Mode Workbench (Dockview Tiling Grid + White React Flow Board)"]
  Shell --> State["Zustand Store + React Query + Live 1s Tick Hub"]
  Shell --> A2UI["Google A2UI v1.0 Bridge (src/whiteboard/a2ui-bridge.ts)"]
  Shell --> API["Hardened Next.js 16 Route Handlers (Rate-Limited + Edge Cached)"]

  API --> CG["CoinGecko Analyst Pro API + Public GeckoTerminal Fallback"]
  API --> RPC["Solana Mainnet JSON-RPC (SPL / Token-2022 + Wallet Balances)"]
  API --> JUP["Jupiter Swap v1 API (Coalesced 1s Ticks, Quotes & Unsigned Swap Tx)"]
  API --> LLM["Modular DeepSeek V4.1 Flash Planner (src/lib/genui/*)"]

  LLM --> Tools["4 Live Evidence Tools (Pools, On-Chain Risk, Jupiter Quote, 90d OHLCV Vol)"]
  Tools --> CG
  Tools --> RPC
  Tools --> JUP

  LLM --> Spec["Declarative GenUiAppSpec JSON (Inputs, Computed Vars, 6 Widget Types)"]
  Spec --> GenUI["Zero-eval Safe Formula AST Engine (src/lib/genui-engine.ts)"]
  CG --> GenUI
  CG --> Quant["Seeded Quant Engine (src/lib/quant-pro.ts: 1,000-Path Block-Bootstrap MC, VaR/CVaR)"]

  GenUI --> Shell
  Quant --> Shell
  A2UI --> Shell
```

---

## Frontend Architecture & Design System

- **Unified Design Tokens (`src/app/globals.css`):** Standardized `:root` + Tailwind `@theme inline` tokens — 4 matte obsidian surfaces (`--surface-0` `#090b10` → `--surface-3` `#1d2536`), unified structural `--border` (`rgba(255,255,255,0.08)`), single sky brand `--accent` (`#38bdf8`), strict semantic `--up` (`#22c55e`) / `--down` (`#ef4444`) reserved exclusively for prices/orders/PnL, consistent `:focus-visible` keyboard rings, and strict `>=11px` minimum typography scale across the entire UI.
- **Battle-Tested UI & State Primitives:**
  - `dockview` (`.dockview-theme-daneon`: 32px tab headers, 1px splitters, tabular-nums, zero glow) for the primary tiling workspace.
  - `@radix-ui/react-{popover,tooltip,dropdown-menu,dialog,tabs}` + `cmdk` for accessible portaled popovers, `⌘K` sortable market picker (`aria-sort` + `th[scope="col"]`), `/` slash command palette, and reliable outside-click dismissal even over React Flow's `d3-zoom` canvas.
  - `zustand` (`src/store/workbenchStore.ts`) + `@tanstack/react-query` (`src/components/Providers.tsx`) + `sonner` toast notifications.
  - **Centralized 1s Live Tick Hub (`src/lib/live-tick-hub.ts`):** Ref-counted per-mint subscriber hub backed by `useSyncExternalStore` that automatically pauses polling when `document.visibilityState === "hidden"` or subscriber count drops to zero.
  - **Consolidated Data Transparency (`src/components/ui/ProvenancePopover.tsx` & `PanelState.tsx`):** Every data pane exposes a single `24×24` `ⓘ` provenance button listing clickable CoinGecko/GeckoTerminal/Solscan/Jupiter verification links with live `"Updated Xs ago"` timestamps, plus uniform `loading` / `empty` / `error` / `stale` states with retry.
- **Clean Modular Codebase:**
  - `src/panels/*` (`PanelRenderer`, `terminal/TerminalPanel`, `compare/ComparePanel`, `whale/WhalePanel`, `genui/GenUiPanel`, `quant/QuantPanel`) — shared panel components rendered identically inside Dockview panes and Whiteboard nodes.
  - `src/components/workbench/right/*` (`RightSidebar`, `RightAiChatPane`, `RightSavedPane`) — clean 2-tab (`AI` | `Lưu`) collapsible right drawer.
  - `src/lib/genui/*` (`types`, `intent`, `tools`, `presets`, `materialize`, `heuristics`, `llm-planner`) + slim `src/lib/agent-genui.ts` orchestrator.

---

## How CoinGecko API Is Used

All CoinGecko requests execute **server-side** through Next.js 16 Route Handlers (`x-cg-pro-api-key` never leaves the server), protected by in-memory TTL caches, Vercel edge `Cache-Control` (`s-maxage` + `stale-while-revalidate`) headers, and automatic public GeckoTerminal fallback (`COINGECKO_API_TIER=auto`).

| Live App Route | CoinGecko / GeckoTerminal Upstream Endpoint(s) | Pro-Exclusive / Special Features | Caching & Role |
| :--- | :--- | :--- | :--- |
| `GET /api/pools` (`src/lib/coingecko.ts`) | `GET /onchain/pools/megafilter?networks=solana&sort=h24_volume_usd_desc&reserve_in_usd_min=50000`, `/onchain/networks/solana/trending_pools`, `/onchain/search/pools?network=solana` | **Pro-exclusive `/pools/megafilter`** for liquidity-screened Solana pools (falls back to `/networks/solana/pools`) | `60s` memory TTL · `s-maxage=20, swr=40` — Watchlist, `⌘K` picker, and Agent pool discovery |
| `GET /api/terminal/candles` | `GET /onchain/networks/solana/pools/{pool}/ohlcv/{minute\|hour\|day}?aggregate={1\|5\|15\|1\|4\|1}` | Live multi-timeframe OHLCV (`1m`, `5m`, `15m`, `1h`, `4h`, `1d`) | `30s–120s` TTL · `s-maxage=15, swr=30` — TradingView `lightweight-charts` candlesticks & mini-charts |
| `GET /api/terminal/pool-full` | `GET /onchain/networks/solana/pools/{pool}?include=base_token,quote_token,dex` + `GET /coins/{id}?localization=false&tickers=false&market_data=true` | Merges live DEX pool telemetry (TVL, FDV, multi-window txns/vol) with CoinGecko Coin Overview (ATH/ATL, rank, description, links) | `30s`/`60s` TTL · `s-maxage=15, swr=30` — `About & Tokenomics` tab & Order-Flow stats |
| `GET /api/terminal/trades-holders` | `GET /onchain/networks/solana/tokens/{mint}/top_holders?holders=40`, `/pools/{pool}/trades`, `/tokens/{mint}/pools` | **Pro-exclusive `/tokens/{mint}/top_holders`** (falls back to Solana RPC `getTokenLargestAccounts`) | `30s`/`90s` TTL · `s-maxage=10, swr=20` — `Transactions`, `Top Holders`, and `Pools & Markets` tabs |
| `GET /api/terminal/markets` | `GET /coins/markets?vs_currency=usd&category=solana-ecosystem&per_page=40&sparkline=true&price_change_percentage=1h,24h,7d` | Live Solana Ecosystem, RWA & Meme market screener with 7-day sparklines | `60s` TTL · `s-maxage=20, swr=40` — `⌘K` screener table & `Solana Screener` tab |
| `GET /api/terminal/compare` | Parallel pool discovery + 15m OHLCV (`36` bars) + CoinGecko token info + Solana RPC | Computes live **Wilder RSI-14**, Vol/TVL, Top-10 Holders & Token-2022 badges across 2–4 tokens or `ai-meme` / `rwa` / `top` presets | `30s` TTL · `s-maxage=15, swr=30` — `/compare` & `/ai-meme` multi-token grid |
| `GET /api/terminal/cross-intel` | Parallel 15m OHLCV (`48` bars) + live trades tape + CoinGecko coin overview | Detects Top-3 volatility/volume spike candles, aggregates Top-3 net-accumulating whale makers, and links verifiable catalysts | `30s` TTL · `s-maxage=20, swr=40` — `/whale` cross-tab spike radar |
| `GET /api/solana-wallet` (`src/lib/solana-wallet-rpc.ts`) | `GET /simple/token_price/solana?contract_addresses=...`, `/onchain/simple/networks/solana/token_price/{mints}`, `/onchain/networks/solana/tokens/multi/{mints}` | **Pro batch `/simple/token_price/solana`** + unknown-mint metadata enrichment | `30s` TTL — live USD valuation of SPL & Token-2022 mainnet wallet holdings |
| `GET /api/quant` & `POST /api/whiteboard-plan` | Server-side `fetchPoolOhlcv90d` (`90d` daily OHLCV) & `fetchTokenSafetyAndTrades` via `src/lib/coingecko.ts` | Feeds 90d volatility `σ`, Block-Bootstrap Monte Carlo, RWA Basket backtests, and Agent ReAct evidence tools | `120s` internal TTL (replaces retired legacy `/api/ohlcv`, `/api/side-question`, `/api/token-intel` routes) |

---

## How Solana & Backend Hardening Work

- **Direct Solana Mainnet JSON-RPC Auditing (`src/lib/solana-onchain.ts`, `GET /api/solana-intel`):** Calls `getAccountInfo` (`jsonParsed`) to classify `SPL Token` vs **Token-2022** extensions (`permanentDelegate`, `transferFeeConfig`, `mintAuthority`, `freezeAuthority`) and `getTokenLargestAccounts` for on-chain holder concentration.
- **Live Mainnet Wallet Portfolio Inspector (`GET /api/solana-wallet`, `WalletConnectPopover.tsx`):** Connects browser wallets (**Phantom**, **Solflare**, **Backpack**) or inspects any Mainnet base58 pubkey (including 1-click watch wallets like `toly.sol`) via parallel `getBalance` + dual `getTokenAccountsByOwner` (SPL + Token-2022), launching a custom wallet stress Micro-App in 1 click.
- **Jupiter v1 Coalesced Ticks, Routing & Unsigned Swap Builder (`GET /api/terminal/tick`, `GET /api/jupiter-quote`, `POST /api/jupiter-swap`):**
  - `/api/terminal/tick` uses **server-side per-mint in-flight promise coalescing** + `900ms` shared cache + `Cache-Control: public, s-maxage=1, stale-while-revalidate=2` so concurrent clients share a single upstream Jupiter slot quote.
  - `/api/jupiter-swap` builds unsigned Solana `VersionedTransaction` payloads (`wrapAndUnwrapSol: true`, `dynamicComputeUnitLimit: true`, `prioritizationFeeLamports: "auto"`) for client-side wallet signing — private keys never touch the server.
- **API Hardening & Abuse Guards (`src/lib/rate-limit.ts`):**
  - Sliding-window in-memory IP rate limiter (`24 req/min` per client IP returning HTTP `429` with `Retry-After`) + `2,000`-character prompt length guard (HTTP `400`) on `POST /api/whiteboard-plan` before invoking LLM/heuristics.
  - Legacy unused v1/v2 routes (`/api/ohlcv`, `/api/side-question`, `/api/token-intel`) removed cleanly; only active production endpoints remain.

---

## How True Dynamic Generative UI & Google A2UI v1.0 Work

1. **Evidence-First ReAct Gathering (`src/lib/genui/*`):** DeepSeek V4.1 Flash runs up to 4 live server tools (`search_coingecko_pools`, `inspect_token_and_onchain_risk`, `check_jupiter_execution`, `analyze_ohlcv_volatility_90d`) before proposing any panel or Micro-App.
2. **Zero-`eval` Safe Formula AST Engine (`src/lib/genui-engine.ts`):** Custom recursive-descent tokenizer, parser, and AST evaluator (zero `eval`, zero `new Function`), rejecting `.`, quotes, `;`, assignment `=`, and forbidden globals (`constructor`, `prototype`, `window`, `globalThis`, `process`), capped at **300 tokens** and **40 AST depth**, with **14 safe math/finance built-ins** (`min`, `max`, `abs`, `sqrt`, `pow`, `round`, `floor`, `ceil`, `log`, `exp`, `clamp`, `if`, `pct`, `safeDiv`) and **16 live CoinGecko market variables** (`spotPrice`, `tvl`, `vol24h`, `feeRate`, `baseApr`, `sigmaAnnual`, `high30d`, `low30d`, `usdToVnd`, etc.).
3. **Seeded Quantitative Engine (`src/lib/quant-pro.ts`):** Deterministic `mulberry32` PRNG, **1,000-path circular block-bootstrap Monte Carlo** on real 90-day CoinGecko log-returns, exact CLMM valuation, 95% VaR/CVaR, Sharpe/Sortino, and multi-asset correlation matrices.
4. **Google A2UI v1.0 Protocol Bridge (`src/whiteboard/a2ui-bridge.ts`):** Emits spec-compliant `createSurface`, `updateDataModel` (`/nodes/<id>`, `/edges`), and `updateComponents` (`@path` bindings + strict UAX #31 identifiers), inspectable in the Right Sidebar's `Lưu` / `Saved & A2UI` tab and exportable as JSON.

---

## Quick Start, Environment & Testing

### Prerequisites
- **Node.js 20+** and **pnpm 10+** (`pnpm@10.32.1`)

### 1. Install & Configure Environment
```bash
pnpm install
cp .env.example .env.local
```

Configure `.env.local` (gitignored — **never commit `.env.local` or real API keys**):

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
Open [http://localhost:3000](http://localhost:3000). Press `⌘K` to search live Solana markets, type `/` to run `/compare $SOL $ETH $JUP` or `/whale $SOL`, flip `Lưới` ↔ `Bảng` to switch between Dockview Tiling and the White Spatial Whiteboard, or click **Connect Wallet** → **toly.sol** to inspect live Solana Mainnet RPC holdings.

### 3. Tests, Lint & Production Build
```bash
pnpm test              # Vitest unit suite: 58/58 tests across 6 suites
pnpm run lint          # ESLint across the full codebase (0 errors, 0 warnings)
pnpm exec tsc --noEmit # Strict TypeScript type-check (0 errors)
pnpm run build         # Production Next.js 16 build
pnpm run start         # Run production server
```

| Test Suite | Coverage |
| :--- | :--- |
| `src/lib/__tests__/genui-engine.test.ts` (14 tests) | Safe zero-`eval` AST evaluator, security blocks, token/depth limits, LLM normalization, 8 `en-US` formats (incl. VND), per-row/per-point `computed` sweeps, `update_genui` carry-over, fallback specs, and null-pool resilience |
| `src/lib/__tests__/quant-pro.test.ts` (16 tests) | Seeded `mulberry32` PRNG, exact CLMM valuation, 1,000-path block-bootstrap Monte Carlo, multi-asset timestamp alignment, VaR/CVaR, correlation matrix, and `/api/quant` validation |
| `src/lib/__tests__/commands.test.ts` (9 tests) | Wilder RSI-14 calculation, `/` slash-command parsing (`/compare`, `/ai-meme`, `/whale`, `/save`, `/load`, `/reset`), VI/EN natural fast-path detection with bespoke guardrails, and SSR-safe workspace persistence |
| `src/lib/__tests__/rate-limit.test.ts` (7 tests) | Sliding-window IP rate limiter, window expiry reset, separate IP bucket isolation, bounded pruning, client IP header parsing, and prompt-length input guard |
| `src/lib/__tests__/a2ui-bridge.test.ts` (6 tests) | Google A2UI v1.0 `createSurface`/`updateDataModel`/`updateComponents` serialization, UAX #31 ID sanitization & collision deduplication, `genui-app`/`custom-calc`/`pool-root` bindings, and Dagre non-overlap (`LR` & `TB`) |
| `src/lib/__tests__/agent-genui-intent.test.ts` (6 tests) | Zero-network VI/EN intent classification (compare, whale, borrow/leverage, DCA, RWA basket, LP), parameter extraction, deterministic GenUI builder formula validation, `update_genui` materialization, and JSON extraction |

---

## Attribution

Powered by live market, DEX pool, OHLCV, holder, and token intelligence from **[CoinGecko API](https://www.coingecko.com/en/api/)** and **[GeckoTerminal](https://www.geckoterminal.com/)**.
Solana on-chain execution quotes and swap routing powered by **Jupiter Swap API v1** and **Solana Mainnet JSON-RPC**.
