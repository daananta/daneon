# DaNeon `[10 Ne]`

**Focused Solana Pre-Trade Verdict, Live Execution & Math-Verified Generative UI Terminal**

> Built for **Long Tail: a CoinGecko API Hackathon on Solana** — *Track: Trading & Financial Markets*

---

## Hackathon Track Rubric Alignment (`Trading & Financial Markets`)

| Judging Dimension | Shipped DaNeon `[10 Ne]` Capabilities | Verifiable Proof in Codebase |
| :--- | :--- | :--- |
| **CoinGecko API Depth & Attribution** | Server-side **CoinGecko Analyst Pro** integration across Pro Onchain DEX pools (`/pools/megafilter`), multi-TF OHLCV, Pool-Full metadata + Coin Overview, Top Holders (`/tokens/{mint}/top_holders`), Live Trades, Multi-Token Compare, Ecosystem Screener, and batch wallet valuation — backed by automatic GeckoTerminal fallback, a persistent **`Powered by CoinGecko API`** status bar, consolidated `ⓘ` **`ProvenancePopover`** verification links on every pane, and full README attribution. | `src/lib/coingecko.ts`, `src/app/api/{pools,terminal/*,solana-wallet,quant}/route.ts`, `src/components/ui/ProvenancePopover.tsx`, `src/components/workbench/DaNeonWorkbench.tsx` |
| **Real Solana Mainnet Integration** | **`POST /api/jupiter-simulate`**: Real Solana Mainnet JSON-RPC `simulateTransaction` dry-run on live Jupiter v1 `VersionedTransaction` payloads (1-click **Public Dry-Run** or **Connected Wallet** mode returning live Mainnet **Slot**, **Compute Units `CU`**, invoked **CPI Programs**, and raw **BPF execution logs** — zero private key, zero gas). Plus instant **Pre-Trade Verdict** (`🟢 SAFE / 🟡 CAUTION / 🔴 HIGH RISK` + live Max Loss `$`), direct **Token-2022 bytecode audit** (`PermanentDelegate`, `TransferFee`, Mint/Freeze), **Mainnet Wallet Portfolio Inspector** (`Phantom`/`Solflare`/`Backpack` + watch-only pubkeys), and Jupiter v1 quotes & unsigned swap builder. | `src/lib/jupiter-simulate.ts`, `src/app/api/jupiter-simulate/route.ts`, `src/components/terminal/TerminalRightStats.tsx`, `src/lib/solana-onchain.ts`, `src/lib/solana-wallet-rpc.ts`, `src/app/api/{solana-intel,solana-wallet,jupiter-quote,jupiter-swap}/route.ts` |
| **Math-Verified Agentic GenUI Harness** | Zero hallucinated finance math: ultra-short trader questions (`"Vào $2k con này an toàn không?"` / `"Is $2k safe?"`) synthesize a focused 3-slider Verdict Micro-App; stateful LRU/TTL sessions (`session-store.ts`); deterministic 5-mode closed-form **Quant Calculator** (`quant-calculator.ts`); **5-stage zero-`eval` AST Boundary, `%`-Scale & Mixed-Unit Formula Verifier** (`math-verifier.ts`, hard `MAX_LLM_CALLS_PER_TURN = 3` guard, slider step auto-alignment, primary-currency breakdown sanitizer); in-place `update_genui` evolution; auto-appended AST KPIs eliminating prose contradictions; interactive **`✓ Math Verified`** audit popover; and **Google A2UI v1.0** wire serialization. | `src/lib/harness/{session-store,quant-calculator,math-verifier}.ts`, `src/lib/genui-engine.ts`, `src/lib/genui/{intent,llm-planner,tools,presets,materialize}.ts`, `src/components/genui/DynamicGenUiRenderer.tsx`, `src/whiteboard/a2ui-bridge.ts` |
| **Focused Pro Trading UX** | **3-Zone Zero-Clutter Top Bar** (Coin Picker `⌘K` + Center Hero **Quick-Ask Bar** + Wallet & `DaNeon AI` drawer); **Decibel-style locked 3-pane Dockview terminal** where core panes never disappear; **Pro Chart** with 5 Solana drawing tools + Decibel floating selection toolbar (color/width/style/lock/1-click delete & draggable anchors), `fx` indicators + native **RSI-14** sub-pane, wheel zoom, `%`/`log`/`Auto`, PNG export; permanently docked 3-tab bottom explorer (`Transactions` \| `Top Holders` \| `Pools`) with permanent `• • •` resize bar + 1-click snap chevron; full **VI / EN** localization. | `src/components/workbench/{DaNeonWorkbench,DockviewWorkspace}.tsx`, `src/components/terminal/{TradingViewChart,TerminalBottomTabs}.tsx`, `src/components/terminal/chart/*`, `src/components/workbench/right/*`, `src/lib/i18n.tsx` |

---

## Why DaNeon Is Different

Most crypto tools force traders to juggle bloated multi-page dashboards, broken chart drawing tools, or chatbots that invent DeFi math. **DaNeon `[10 Ne]`** delivers a single, laser-focused **Solana Pre-Trade Verdict, Live Execution & Math-Verified Generative UI Terminal** (`VI | EN` bilingual, Vietnamese default):

1. **3-Zone Zero-Clutter Top Bar — Instant Entry in 1 Second:**
   - **Left:** `10 Ne DaNeon` + live `CoinPickerDropdown` (`⌘K` sortable Solana market screener).
   - **Center (Hero Quick-Ask Bar):** Type any short trader question (*`"Vào $2k con này an toàn không?"`*, *`"Chia $10k: 60% Spot + 40% LP"`*) or slash command (`/compare $SOL $ETH $JUP`, `/whale $SOL`, `/ai-meme`) and press `Enter` — slash commands mount live tabs immediately, while natural questions open the dedicated **`DaNeon AI`** drawer and launch a Math-Verified Generative UI Micro-App in one step.
   - **Right:** `VI | EN` language toggle · `WalletConnectPopover` (`Phantom` / `Solflare` / `Backpack` + watch-only Mainnet pubkeys) · `✨ AI` copilot drawer toggle.
2. **Decibel-Style Locked 3-Pane Dockview Terminal (Core Panes Never Vanish):**
   - **Pro Chart (`SOL / USDC`):** `lightweight-charts` with 5 focused Solana trader drawing tools (**Crosshair**, **Trendline**, **Horizontal Support/Resistance**, **Rectangle Zone**, **Measure Ruler**), draggable blue anchor handles, and a **Decibel-style floating selection toolbar** right above any selected drawing (5 colors, `1px`/`2px`/`3px` width, Solid/Dashed, Lock/Unlock, and **1-click Delete** + `Del`/`Backspace`), plus `fx` overlays (**SMA 20/50**, **EMA 9/21**, **Bollinger Bands**, **VWAP**, native **RSI-14** sub-pane), `%`/`log`/`Auto` scaling, and PNG export.
   - **Permanently Docked 3-Tab Bottom Explorer (`Giao dịch & Ví` / `Trades & Holders`):** Clean 3-tab Solana data bar (**`Transactions`** | **`Top Holders`** | **`Pools`**) with a permanent horizontal `• • •` drag sash (smooth from `42px` strip up to `65%` height) and a **1-click snap chevron** (`compact 44px` ↔ `normal 34%` ↔ `tall 56%`).
   - **Permanently Docked Pre-Trade Verdict & Live Execution (`Phán quyết & Swap` / `Verdict & Swap`):** Instant 0-LLM **Pre-Trade Verdict** (`🟢 AN TOÀN / SAFE`, `🟡 CẨN TRỌNG / CAUTION`, `🔴 NGUY HIỂM / HIGH RISK`, live `score/100`, 3 on-chain/liquidity checks, and live-synced **Est. Max Loss (-20%)** + **Live Impact**) paired directly with **Jupiter Swap** (`$100` / `$1K` / `$2K` / `$5K`) and **1-Click Real Mainnet `simulateTransaction`** returning live Mainnet Slot, Compute Units (`CU`), CPI programs, and raw BPF logs with **0 signing and 0 gas**.
   - **User-Added Tabs (`+` New Tab):** Open closable (`×`) tabs for **Quick Verdict ($2K)**, **Whale Spike Radar (`/whale`)**, **Multi-Token Compare (`/compare`)**, extra coins, or bespoke AI Micro-Apps while the 3 core panes stay permanently locked and recoverable.
3. **Math-Verified Agentic Generative UI Harness (Zero Hallucinated Finance Math):**
   - Short trader prompts (*`"Vào $2k con này an toàn không?"`*, *`"Is $2k safe?"`*) automatically produce a crisp **3-slider Pre-Trade Verdict Micro-App** (`Position Size $`, `Stop Loss %`, `Take Profit %`, Verdict alert banner, 4 exact KPIs, and a 6-row `-30%..+30%` USD & VND shock table) instead of bloated forms.
   - Complex scenarios (*Kamino borrow + liquidation + VND living cashflow, DCA dip ladders, Spot+LP splits, RWA yield baskets, or live wallet stress tests*) run through **DeepSeek V4.1 Flash (`deepseek-flash`)** backed by 6 live tools (including deterministic `compute_quant_math` and `verify_formula_spec`), strictly capped at **`MAX_LLM_CALLS_PER_TURN = 3`**, verified by our **5-stage zero-`eval` AST Boundary, `%`-Scale & Mixed-Unit Formula Verifier**, and evolve in-place via `update_genui` (*`"Thêm thanh trượt phí trượt giá 0.5%"`*) with exact AST-evaluated KPIs auto-appended to chat replies.

---

## Live Production Screenshots

### 1. Focused 3-Pane Solana Verdict & GenUI Terminal (Decibel Drawings, Pre-Trade Verdict & Mainnet `simulateTransaction`)
*Zero-clutter 3-zone Top Bar with centered Quick-Ask bar, Decibel-style floating selection toolbar right above a drawn trendline (colors, width, style, lock, 1-click delete), permanently locked 3-tab bottom explorer with `• • •` resize bar + snap chevron, instant Pre-Trade Verdict (`🟢 AN TOÀN`), and real Solana Mainnet `simulateTransaction` receipt (Slot, CU, CPI programs, BPF logs).*

![Focused 3-Pane Solana Pre-Trade Verdict & GenUI Terminal](public/screenshots/01-dockview-dashboard.png)

### 2. Instant Quick-Ask Slash Commands & Live Multi-Token Compare Tab (`/compare $SOL $ETH $JUP`)
*Executing `/compare $SOL $ETH $JUP` directly from the Top Bar Quick-Ask bar opens a closable side-by-side comparison tab with live ticking mini-charts, Wilder RSI-14, Vol/TVL, Top-10 Holders, Token-2022 badges, and verifiable CoinGecko/Solscan provenance links.*

![Live Multi-Token Compare Tab via Quick-Ask Bar](public/screenshots/02-compare-command-bar.png)

---

## System Architecture

```mermaid
flowchart LR
  User["Solana Trader / Quant"] --> Shell["Focused 3-Pane Dockview Terminal + 3-Zone Quick-Ask Top Bar"]
  Shell --> State["Zustand Store + React Query + Live 1s Tick Hub"]
  Shell --> A2UI["Google A2UI v1.0 Serializer (src/whiteboard/a2ui-bridge.ts)"]
  Shell --> API["Hardened Next.js 16 Route Handlers (Rate-Limited + Edge Cached)"]

  API --> CG["CoinGecko Analyst Pro API + GeckoTerminal Fallback"]
  API --> RPC["Solana Mainnet JSON-RPC (Token-2022, Wallet RPC, simulateTransaction)"]
  API --> JUP["Jupiter Swap v1 API (1s Coalesced Ticks, Quotes, Unsigned Swap + Dry-Run)"]
  API --> Harness["Agentic Math-Verification Harness (MAX_LLM_CALLS_PER_TURN = 3)"]

  Harness --> Session["Bounded LRU/TTL Session Store (src/lib/harness/session-store.ts)"]
  Harness --> Tools["6 Agent Tools (Pools, Risk, Jupiter, 90d Vol, compute_quant_math, verify_formula_spec)"]
  Tools --> CG
  Tools --> RPC
  Tools --> JUP
  Tools --> Calc["Closed-Form Quant Calculator (src/lib/harness/quant-calculator.ts)"]

  Harness --> Verifier["5-Stage AST Boundary, %-Scale & Mixed-Unit Verifier (src/lib/harness/math-verifier.ts)"]
  Verifier --> GenUI["Zero-eval Safe Formula AST Engine + Math Verified Badge (src/lib/genui-engine.ts)"]
  CG --> GenUI
  CG --> Quant["Seeded Quant Engine (src/lib/quant-pro.ts: 1,000-Path Block-Bootstrap MC, VaR/CVaR)"]

  GenUI --> Shell
  Quant --> Shell
  A2UI --> Shell
```

---

## Frontend Architecture & Design System

- **Unified Design Tokens (`src/app/globals.css`):** Standardized `:root` + Tailwind `@theme inline` tokens — matte obsidian surfaces (`--surface-0` `#090b10` → `--surface-3` `#1d2536`), unified structural `--border` (`rgba(255,255,255,0.08)`), single sky brand `--accent` (`#38bdf8`), strict semantic `--up` (`#22c55e`) / `--down` (`#ef4444`) reserved exclusively for prices/orders/PnL, consistent `:focus-visible` keyboard rings, and strict `>=11px` minimum typography scale across the entire UI.
- **Locked Dockview Workspace (`src/components/workbench/DockviewWorkspace.tsx`):** Persisted under `daneon_dock_layout_v2` with automatic self-healing if any core panel (`CORE_CHART_ID`, `CORE_TRADES_ID`, `CORE_STATS_ID`) is missing, locked core tabs (`data-core-panel="true"` hiding close `×`), closable user tabs (`GenUI`, `Compare`, `Whale`, extra coins), permanent bottom `• • •` resize sash (`minimumHeight: 42`), and 1-click bottom snap chevron (`data-testid="bottom-pane-snap-btn"`).
- **Interactive Decibel-Style Chart Drawings (`src/components/terminal/chart/*`):** Wide `16px` transparent SVG hit-targets with pointer capture so clicks select lines/zones reliably over `lightweight-charts`, draggable blue anchor handles persisted in `localStorage`, and a canvas-clamped floating selection toolbar (`data-testid="drawing-floating-toolbar"`) with 5 preset colors, `1–3px` stroke width, Solid/Dashed toggle, Lock/Unlock, and prominent 1-click Delete (`data-testid="drawing-delete-btn"`).
- **Centralized 1s Live Tick Hub (`src/lib/live-tick-hub.ts`) & Data Provenance (`ProvenancePopover.tsx`):** Ref-counted `useSyncExternalStore` price hub that pauses when hidden, single `24×24` `ⓘ` provenance button per data surface listing clickable CoinGecko / GeckoTerminal / Solscan / Jupiter verification links, global **`Powered by CoinGecko API`** attribution bar, and uniform `loading` / `empty` / `error` / `stale` panel states.
- **Dedicated `DaNeon AI` Copilot Drawer (`src/components/workbench/right/*`):** Single-purpose `360px` drawer fed directly by the Top Bar Quick-Ask input (`externalPromptRequest`), featuring 3 concise 1-click starter prompts (*`"Vào $2k con này an toàn không?"`*, *`"Chia $10k: 60% Spot + 40% LP"`*, *`"/whale"`*), live harness tool trace steps, session continuity, LLM call budget indicator, and math audit badge.

---

## How CoinGecko API Is Used

All CoinGecko requests execute **server-side** through Next.js 16 Route Handlers (`x-cg-pro-api-key` never leaves the server), protected by in-memory TTL caches, Vercel edge `Cache-Control` (`s-maxage` + `stale-while-revalidate`) headers, and automatic public GeckoTerminal fallback (`COINGECKO_API_TIER=auto`).

| Live App Route | CoinGecko / GeckoTerminal Upstream Endpoint(s) | Pro-Exclusive / Special Features | Caching & Role |
| :--- | :--- | :--- | :--- |
| `GET /api/pools` (`src/lib/coingecko.ts`) | `GET /onchain/pools/megafilter?networks=solana&sort=h24_volume_usd_desc&reserve_in_usd_min=50000`, `/onchain/networks/solana/trending_pools`, `/onchain/search/pools?network=solana` | **Pro-exclusive `/pools/megafilter`** for liquidity-screened Solana pools (falls back to `/networks/solana/pools`) | `60s` memory TTL · `s-maxage=20, swr=40` — Watchlist, `⌘K` picker, and Agent pool discovery |
| `GET /api/terminal/candles` | `GET /onchain/networks/solana/pools/{pool}/ohlcv/{minute\|hour\|day}?aggregate={1\|5\|15\|1\|4\|1}` | Live multi-timeframe OHLCV (`1m`, `5m`, `15m`, `1h`, `4h`, `1d`) | `30s–120s` TTL · `s-maxage=15, swr=30` — TradingView Pro candlesticks, `fx` indicators, RSI-14 & mini-charts |
| `GET /api/terminal/pool-full` | `GET /onchain/networks/solana/pools/{pool}?include=base_token,quote_token,dex` + `GET /coins/{id}?localization=false&tickers=false&market_data=true` | Merges live DEX pool telemetry (TVL, FDV, multi-window txns/vol) with CoinGecko Coin Overview (ATH/ATL, rank, description, links) | `30s`/`60s` TTL · `s-maxage=15, swr=30` — Pre-Trade Verdict stats & Pool details disclosure |
| `GET /api/terminal/trades-holders` | `GET /onchain/networks/solana/tokens/{mint}/top_holders?holders=40`, `/pools/{pool}/trades`, `/tokens/{mint}/pools` | **Pro-exclusive `/tokens/{mint}/top_holders`** (falls back to Solana RPC `getTokenLargestAccounts`) | `30s`/`90s` TTL · `s-maxage=10, swr=20` — Bottom 3-tab explorer (`Transactions`, `Top Holders`, `Pools`) |
| `GET /api/terminal/markets` | `GET /coins/markets?vs_currency=usd&category=solana-ecosystem&per_page=40&sparkline=true&price_change_percentage=1h,24h,7d` | Live Solana Ecosystem, RWA & Meme market screener with 7-day sparklines | `60s` TTL · `s-maxage=20, swr=40` — `⌘K` sortable market picker |
| `GET /api/terminal/compare` | Parallel pool discovery + 15m OHLCV (`36` bars) + CoinGecko token info + Solana RPC | Computes live **Wilder RSI-14**, Vol/TVL, Top-10 Holders & Token-2022 badges across 2–4 tokens or `ai-meme` / `rwa` / `top` presets | `30s` TTL · `s-maxage=15, swr=30` — `/compare` & `/ai-meme` multi-token grid |
| `GET /api/terminal/cross-intel` | Parallel 15m OHLCV (`48` bars) + live trades tape + CoinGecko coin overview | Detects Top-3 volatility/volume spike candles, aggregates Top-3 net-accumulating whale makers, and links verifiable catalysts | `30s` TTL · `s-maxage=20, swr=40` — `/whale` spike radar |
| `GET /api/solana-wallet` (`src/lib/solana-wallet-rpc.ts`) | `GET /simple/token_price/solana?contract_addresses=...`, `/onchain/simple/networks/solana/token_price/{mints}`, `/onchain/networks/solana/tokens/multi/{mints}` | **Pro batch `/simple/token_price/solana`** + unknown-mint metadata enrichment | `30s` TTL — live USD valuation of SPL & Token-2022 mainnet wallet holdings |
| `GET /api/quant` & `POST /api/whiteboard-plan` | Server-side `fetchPoolOhlcv90d` (`90d` daily OHLCV) & `fetchTokenSafetyAndTrades` via `src/lib/coingecko.ts` | Feeds 90d volatility `σ`, Block-Bootstrap Monte Carlo, RWA Basket backtests, and Agentic Math-Verification Harness tools | `120s` internal TTL · IP rate-limited (`24 req/min`) + stateful session continuity |

---

## Solana Mainnet Integration & Backend Hardening

| Solana / Execution Route | What It Executes Live on Solana Mainnet | Security & Reliability Guarantees |
| :--- | :--- | :--- |
| **`POST /api/jupiter-simulate`** (`src/lib/jupiter-simulate.ts`) | Fetches a live Jupiter v1 quote + serialized `VersionedTransaction` (`dynamicComputeUnitLimit: true`, `wrapAndUnwrapSol: true`, `prioritizationFeeLamports: "auto"`), then executes **real Solana Mainnet JSON-RPC `simulateTransaction`** (`encoding: "base64"`, `sigVerify: false`, `replaceRecentBlockhash: true`, `commitment: "processed"`) across RPC failover candidates. Returns live **Slot**, **Compute Units (`CU`)**, decoded **CPI Programs** (Jupiter v6, Orca Whirlpool, Raydium CLMM/CPMM/AMM, Meteora DLMM, SPL Token, Token-2022, ComputeBudget, etc.), and raw **BPF execution logs**. | Supports **1-click Public Dry-Run** (`PUBLIC_DRY_RUN_SIGNER`) OR **Connected Wallet** mode with **0 signing and 0 gas**; hostname-only RPC labels (never leaks RPC API keys); `Cache-Control: no-store`; Zod input validation (`HTTP 400` on invalid mints/amounts). |
| `GET /api/solana-intel` (`src/lib/solana-onchain.ts`) | Calls Mainnet `getAccountInfo` (`jsonParsed`) to classify `SPL Token` vs **Token-2022** extensions (`permanentDelegate`, `transferFeeConfig`, `mintAuthority`, `freezeAuthority`) and `getTokenLargestAccounts` for on-chain top-holder concentration. | Server-side RPC failover (`SOLANA_RPC_URL` → `api.mainnet-beta.solana.com` → `solana-rpc.publicnode.com`). |
| `GET /api/solana-wallet` (`src/lib/solana-wallet-rpc.ts`) | Connects browser wallets (**Phantom**, **Solflare**, **Backpack**) or inspects any Mainnet base58 pubkey (including 1-click watch wallets like `toly.sol`) via parallel `getBalance` + dual `getTokenAccountsByOwner` (SPL + Token-2022) and launches a custom wallet stress Micro-App in 1 click. | Read-only RPC inspection; never requests private keys or blind signatures. |
| `GET /api/terminal/tick`, `GET /api/jupiter-quote`, `POST /api/jupiter-swap` | Coalesced 1s Jupiter slot ticks, live multi-hop route quotes vs single-pool AMM impact, and unsigned `VersionedTransaction` swap preparation for client-side wallet signing. | Per-mint in-flight promise coalescing + `900ms` shared cache + `Cache-Control: public, s-maxage=1, stale-while-revalidate=2`. |
| `POST /api/whiteboard-plan` (`src/lib/rate-limit.ts`) | Sliding-window IP rate limiter (`24 req/min` per client IP returning `HTTP 429` with `Retry-After`) + `2,000`-character prompt guard (`HTTP 400`) + stateful `sessionId` harness tracking. | Strict Zod schema validation on every request body. |

---

## Math-Verified Agentic GenUI Harness & Google A2UI v1.0

1. **Short Pre-Trade Verdict Micro-Apps (`isQuickVerdictPrompt`, `buildQuickVerdictGenUiSpec`):** Ultra-short questions (*`"Vào $2k con này an toàn không?"`*, *`"Is $2k safe?"`*) synthesize a clean **3-slider Verdict Micro-App** grounded in live CoinGecko Pro TVL/volatility + Solana RPC Token-2022 risk + Jupiter slippage, with a prominent Verdict banner (`🟢 AN TOÀN` / `🟡 CẨN TRỌNG` / `🔴 NGUY HIỂM`), 4 exact KPIs (`Max Loss at SL`, `Target Profit at TP`, `Est. Slippage Cost`, `R:R`), and a 6-row `-30%..+30%` USD & VND price shock table.
2. **Stateful Harness Sessions (`src/lib/harness/session-store.ts`):** Bounded server-side LRU/TTL session store (`MAX_SESSIONS = 200`, `SESSION_TTL_MS = 30m`) remembering verified live pool facts, deterministic quant calculations, `lastMathAudit`, `turnCount`, and `cumulativeLlmCalls` across multi-turn in-place evolutions (`update_genui`, e.g. *`"Thêm thanh trượt phí trượt giá 0.5%"`*).
3. **Deterministic Closed-Form Quant Calculator (`src/lib/harness/quant-calculator.ts`):** Exposed as `compute_quant_math` across **5 exact financial models** (`clmm_lp`, `borrow_liquidation`, `dca_vs_savings`, `spot_lp_split`, `rwa_yield`) returning exact closed-form outputs plus `formulasUsed`.
4. **5-Stage Zero-`eval` AST Boundary, `%`-Scale & Mixed-Unit Formula Verifier (`src/lib/harness/math-verifier.ts` & `src/lib/genui-engine.ts`):**
   - Custom recursive-descent tokenizer, parser, and AST evaluator (**zero `eval`, zero `new Function`**), capped at **300 tokens** and **40 AST depth**, with automatic slider step alignment (`min=7, default=30, step=7` → `step=1` so HTML range inputs never snap away from `defaultValue`).
   - Runs **5 automated checks**: (1) AST & safe symbol validation, (2) multi-point boundary sweep (`defaults`, `all-min`, `all-max`, per-input min/max flips) catching raw divisor `/ 0` and `sqrt`/`log`/`exp`/`pow` domain overflows, (3) `%`-unit scale trap (`capital * apy`, `pow(1 + apy, years)`) & mixed-currency USD/VND `breakdown` bar detection (with primary-currency auto-sanitization in `verifyAndAttachMathAudit`), (4) KPI sensitivity rejecting hardcoded constants, and (5) financial sanity bounds (`healthFactor > 0`, scenario-table row variance).
   - **Strict Budget Guard (`MAX_LLM_CALLS_PER_TURN = 3`):** Enforced inside `src/lib/genui/llm-planner.ts` with targeted verifier auto-repair + zero prose-vs-KPI contradictions (`appendVerifiedKpiSummary` in `materialize.ts` appends up to 4 exact AST-evaluated default KPIs to every Micro-App chat reply).
   - **Interactive `✓ Math Verified` Audit Popover (`DynamicGenUiRenderer.tsx`) & Google A2UI v1.0 Serializer (`a2ui-bridge.ts`):** Every Micro-App displays its live `GenUiMathAudit` (`5/5 PASS`, boundary points tested, engine version, repair status) and synchronizes spec-compliant A2UI v1.0 payloads.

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
Open [http://localhost:3000](http://localhost:3000). Type `"Vào $2k con này an toàn không?"` or `/compare $SOL $ETH $JUP` directly into the centered Top Bar Quick-Ask bar, draw a trendline on the Pro Chart and click it for the Decibel floating selection/delete toolbar, click **Simulate TX** inside the Pre-Trade Verdict & Swap panel to execute a real Solana Mainnet `simulateTransaction` dry-run with live BPF logs, or click **Connect Wallet** → **toly.sol** to inspect live Solana Mainnet RPC holdings.

### 3. Tests, Lint & Production Build
```bash
pnpm test              # Vitest unit suite: 90/90 tests across 9 suites (zero live network calls)
pnpm run lint          # ESLint across the full codebase (0 errors, 0 warnings)
pnpm exec tsc --noEmit # Strict TypeScript type-check (0 errors)
pnpm run build         # Production Next.js 16 build
pnpm run start         # Run production server
```

| Test Suite | Tests | Coverage |
| :--- | :---: | :--- |
| `src/lib/__tests__/quant-pro.test.ts` | **16** | Seeded `mulberry32` PRNG, exact CLMM valuation, 1,000-path block-bootstrap Monte Carlo, multi-asset timestamp alignment, VaR/CVaR, correlation matrix, and `/api/quant` validation |
| `src/lib/__tests__/genui-engine.test.ts` | **14** | Safe zero-`eval` AST evaluator, security blocks, token/depth limits, LLM normalization, 8 `en-US` formats (incl. VND), per-row/per-point `computed` sweeps, `update_genui` carry-over, fallback specs, and null-pool resilience |
| `src/lib/__tests__/harness-math-verifier.test.ts` | **14** | All 5 deterministic `computeQuantMath` financial models, 5-stage AST boundary & `%`-scale trap verifier (`capital * apy`, `pow(1 + apy, years)`, `min=0` div-by-zero, `sqrt`/`exp` overflows, dead KPIs, unknown vars), mixed USD+VND & `>1000x` scale breakdown detection + auto-sanitization, misaligned slider step auto-alignment (`min=7, default=30, step=7` → `step=1`), built-in fallback specs (5/5), session LRU/TTL bounds, strict `MAX_LLM_CALLS_PER_TURN = 3` guard, and mocked auto-repair loop |
| `src/lib/__tests__/jupiter-simulate.test.ts` | **11** | CPI program extraction from Solana BPF logs, simulation error summaries (`InsufficientFunds`, slippage `6001`, `AnchorError`), Zod schema validation, RPC candidate failover & hostname sanitization, and `POST /api/jupiter-simulate` HTTP 400 guards |
| `src/lib/__tests__/commands.test.ts` | **9** | Wilder RSI-14 calculation, `/` slash-command parsing (`/compare`, `/ai-meme`, `/whale`, `/save`, `/load`, `/reset`), VI/EN natural fast-path detection with bespoke guardrails, and SSR-safe workspace persistence |
| `src/lib/__tests__/agent-genui-intent.test.ts` | **8** | Zero-network VI/EN intent classification (compare, whale, borrow/leverage, DCA, RWA basket, LP), parameter extraction, Micro-App modification guard (`"Thêm thanh trượt phí trượt giá 0.5%"` → `update_genui`, never `jupiter-routing`), short Pre-Trade Verdict (`"Vào $2k con này an toàn không?"` → 5/5 AST-verified 3-slider Verdict Micro-App with exact `-$300` SL & auto-appended KPIs), deterministic GenUI builders, `update_genui` value carry-over, and JSON extraction |
| `src/lib/__tests__/rate-limit.test.ts` | **7** | Sliding-window IP rate limiter, window expiry reset, separate IP bucket isolation, bounded pruning, client IP header parsing, and prompt-length input guard |
| `src/lib/__tests__/a2ui-bridge.test.ts` | **6** | Google A2UI v1.0 `createSurface`/`updateDataModel`/`updateComponents` serialization, UAX #31 ID sanitization & collision deduplication, `genui-app`/`custom-calc`/`pool-root` bindings, and Dagre non-overlap (`LR` & `TB`) |
| `src/lib/__tests__/chart-indicators.test.ts` | **5** | Pure TradingView chart technical indicator series (`SMA`, `EMA`, `Bollinger Bands`, `VWAP`, and Wilder `RSI-14` sub-pane math) with deterministic boundary verification |
| **Total** | **90** | **9 / 9 suites passing · 100% deterministic · 0 live network or LLM calls** |

---

## Attribution

- Powered by **[CoinGecko API](https://www.coingecko.com/en/api/)** (CoinGecko Analyst Pro & Onchain DEX API) and **[GeckoTerminal](https://www.geckoterminal.com/)** for live Solana pool discovery, OHLCV candlesticks, top holders, trades, token metadata, and ecosystem market data.
- Powered by **[Jupiter Swap API v1](https://station.jup.ag/)** and **Solana Mainnet JSON-RPC** (`simulateTransaction`, `getAccountInfo`, `getTokenAccountsByOwner`, `getTokenLargestAccounts`) for live multi-hop routing, unsigned `VersionedTransaction` execution, and on-chain dry-run simulation.
