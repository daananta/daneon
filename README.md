# DaNeon `[10 Ne]`

**Dual-Mode Solana Quantitative Terminal (Dockview Pro Tiling + Off-White Spatial Whiteboard) & Math-Verified Dynamic Generative-UI Lab**

> Built for **Long Tail: a CoinGecko API Hackathon on Solana** — *Track: Trading & Financial Markets*

---

## Hackathon Track Rubric Alignment (`Trading & Financial Markets`)

| Judging Dimension | Shipped DaNeon `[10 Ne]` Capabilities | Verifiable Proof in Codebase |
| :--- | :--- | :--- |
| **CoinGecko API Depth & Attribution** | Server-side **CoinGecko Analyst Pro** integration across Pro Onchain DEX pools (`/pools/megafilter`), multi-TF OHLCV, Pool-Full metadata + Coin Overview, Top Holders (`/tokens/{mint}/top_holders`), Live Trades, Multi-Token Compare, Ecosystem Screener, and batch wallet valuation — backed by automatic GeckoTerminal fallback, a persistent **`Powered by CoinGecko API`** status bar, consolidated `ⓘ` **`ProvenancePopover`** verification links on every pane, and full README attribution. | `src/lib/coingecko.ts`, `src/app/api/{pools,terminal/*,solana-wallet,quant}/route.ts`, `src/components/ui/ProvenancePopover.tsx`, `src/components/workbench/DaNeonWorkbench.tsx` |
| **Real Solana Mainnet Integration** | **NEW `POST /api/jupiter-simulate`**: Real Solana Mainnet JSON-RPC `simulateTransaction` dry-run on live Jupiter v1 `VersionedTransaction` payloads (1-click **Public Dry-Run** or **Connected Wallet** mode returning live Mainnet **Slot**, **Compute Units `CU`**, invoked **CPI Programs**, and raw **BPF execution logs** — zero private key, zero gas). Plus direct **Token-2022 bytecode audit** (`PermanentDelegate`, `TransferFee`, Mint/Freeze), **Mainnet Wallet Portfolio Inspector** (`Phantom`/`Solflare`/`Backpack` + watch-only pubkeys), and Jupiter v1 quotes & unsigned swap builder. | `src/lib/jupiter-simulate.ts`, `src/app/api/jupiter-simulate/route.ts`, `src/lib/solana-onchain.ts`, `src/lib/solana-wallet-rpc.ts`, `src/app/api/{solana-intel,solana-wallet,jupiter-quote,jupiter-swap}/route.ts` |
| **Math-Verified Agentic GenUI Harness** | Zero hallucinated finance math: stateful multi-turn harness sessions (`MAX_SESSIONS = 200`, `30m` TTL), deterministic closed-form **Quant Calculator** tool (`clmm_lp`, `borrow_liquidation`, `dca_vs_savings`, `spot_lp_split`, `rwa_yield`), **5-stage zero-`eval` AST Boundary & `%`-Scale Formula Verifier** with a strict **`MAX_LLM_CALLS_PER_TURN = 3`** budget guard (including targeted auto-repair), interactive **`✓ Math Verified`** audit popover inside every Micro-App, and **Google A2UI v1.0** wire sync. | `src/lib/harness/{session-store,quant-calculator,math-verifier}.ts`, `src/lib/genui-engine.ts`, `src/lib/genui/{llm-planner,tools,presets,materialize}.ts`, `src/components/genui/DynamicGenUiRenderer.tsx`, `src/whiteboard/a2ui-bridge.ts` |
| **Pro Trading UX** | Dual-mode **Dockview Tiling Terminal (`Lưới`)** at 100% zoom + matte off-white Black-Grid **Spatial Board (`Bảng`)** with compact metric cards & `↗` zero-remount jump; full **TradingView-grade Pro Chart** (left drawing rail, `fx` indicators + native **RSI-14** sub-pane, wheel zoom, `%`/`log`/`Auto`, PNG export); `⌘K` / `/` command bar; `⌘S` saved workspaces; full **VI / EN** bilingual localization. | `src/components/terminal/TradingViewChart.tsx`, `src/components/terminal/chart/{indicators,drawing-types,ChartDrawingOverlay}.*`, `src/panels/*`, `src/lib/commands.ts`, `src/lib/i18n.tsx` |

---

## Why DaNeon Is Different

Most crypto apps force traders to choose between rigid single-token terminals, noisy low-contrast canvases, or text-only chatbots that hallucinate DeFi math. **DaNeon `[10 Ne]`** unifies live CoinGecko Analyst Pro market intelligence, direct Solana Mainnet RPC bytecode auditing & live `simulateTransaction` dry-runs, Jupiter v1 execution, and a **Math-Verified Dynamic Generative UI Micro-App Harness** inside a clean dual-mode desktop workbench (`VI | EN` bilingual, Vietnamese default):

1. **Dual-Mode Architecture (`Lưới` / Grid ↔ `Bảng` / Board):**
   - **Primary Mode — `Lưới` / Grid (Dockview Tiling Dashboard):** Opens immediately at **100% zoom** into a readable 3-pane Solana terminal (**TradingView-grade Pro Chart** with left drawing rail, `fx` SMA/EMA/Bollinger/VWAP overlays + native **RSI-14** sub-pane, wheel zoom, `%`/`log`/`Auto`, PNG export; **Order-Flow, Live Jupiter Swap & 1-Click Mainnet TX Simulator**; and **Transactions / Holders / Markets / Screener**). Drag any tab to split, stack, resize, or add Compare/Whale/GenUI panes; press `⌘S` to persist both the Dockview tiling layout JSON and Board graph under named workspaces.
   - **Secondary Mode — `Bảng` / Board (Matte Off-White Black-Grid Spatial Board):** Flip cleanly to an off-white React Flow canvas (`#f6f7f9` matte black-grid) with compact metric cards, `↗` **zero-remount jump** straight back into the corresponding Dockview tab, 4-corner `<NodeResizer />` handles with persisted custom dimensions, zoom-compensated controls, and parallel What-If strategy branching.
2. **Math-Verified Dynamic Generative UI (`genui-app`) + Zero-Latency Slash Commands (`⌘K` / `/`):**
   - Instant `/` slash commands (`/compare $SOL $ETH $JUP`, `/ai-meme`, `/compare rwa`, `/whale $SOL`, `/save`, `/load`, `/reset`) and natural-language fast-paths mount live multi-token comparison grids (3 ticking mini-charts + Wilder RSI-14 + Top-10 Holders) and whale spike radars in milliseconds.
   - For bespoke multi-constraint financial scenarios (*Kamino/Marginfi borrow carry + liquidation price + living expenses + VND conversion, multi-tranche DCA dip ladders, Spot+LP splits, RWA yield baskets, or connected wallet stress tests*), **DeepSeek V4.1 Flash (`deepseek-flash`)** queries live CoinGecko Pro, Solana RPC, Jupiter, and the deterministic `compute_quant_math` calculator first, then synthesizes a declarative interactive **Micro-App** checked by our **5-stage zero-`eval` AST Boundary & `%`-Scale Formula Verifier** — exposing a clickable **`✓ Math Verified`** audit popover inside every Micro-App and supporting **in-place evolution (`update_genui`)** across stateful sessions.
3. **Real Solana Mainnet Execution & Custody Verification:**
   - Run real **Mainnet `simulateTransaction` dry-runs** (`POST /api/jupiter-simulate`) directly inside the Jupiter Swap card — returning real Mainnet Slot, Compute Units (`CU`), decoded CPI program badges, and collapsible BPF execution logs with zero signing and zero gas.
   - Direct Solana Mainnet JSON-RPC `jsonParsed` decoding (`SPL Token` vs `Token-2022` `permanentDelegate`, `transferFeeConfig`, `mintAuthority`, `freezeAuthority`), live **Mainnet Wallet Portfolio Inspector** (`Phantom` / `Solflare` / `Backpack` + 1-click watch addresses), and live **Jupiter v1** multi-hop routing + unsigned `VersionedTransaction` swap preparation.

---

## Live Production Screenshots

### 1. Default 3-Pane Dockview Tiling Dashboard (`Lưới` / Grid at 100% Zoom)
*Readable 3-pane default Solana terminal (`SOL / USDC` TradingView Pro candlestick chart with drawing rail & `fx` indicators, live Order-Flow & Jupiter Swap + Mainnet TX Simulator, and 5-tab CoinGecko Transactions/Holders/Markets drawer), clean single-row top bar, consolidated `ⓘ` Data Sources popover, `Powered by CoinGecko API` status bar, and collapsible Right Sidebar (`AI` | `Lưu`).*

![Default 3-Pane Dockview Trading Dashboard](public/screenshots/01-dockview-dashboard.png)

### 2. Zero-Latency Slash Commands & Live Multi-Token Compare Tab (`/compare $SOL $ETH $JUP`)
*Radix Portal + `cmdk` command palette (`⌘K` sortable market table + `/` slash commands with reliable click-outside dismissal) spawning a live side-by-side multi-token comparison tab with ticking mini-charts, Wilder RSI-14, Vol/TVL, Top-10 Holders, and verifiable CoinGecko/Solscan source links.*

![Live Multi-Token Compare Tab via Slash Command](public/screenshots/02-compare-command-bar.png)

### 3. Matte Off-White Spatial Whiteboard (`Bảng` / Board View)
*Clean off-white React Flow Black-Grid canvas with compact dark obsidian trading cards, `↗` zero-remount focus jump, 4-corner `<NodeResizer />` drag handles, zoom-compensated controls, and What-If strategy branching.*

![Crisp White Spatial Whiteboard View](public/screenshots/03-white-board-view.png)

---

## System Architecture

```mermaid
flowchart LR
  User["Trader / Quant Researcher"] --> Shell["Dual-Mode Workbench (Dockview Grid + Off-White Spatial Board)"]
  Shell --> State["Zustand Store + React Query + Live 1s Tick Hub"]
  Shell --> A2UI["Google A2UI v1.0 Bridge (src/whiteboard/a2ui-bridge.ts)"]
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

  Harness --> Verifier["5-Stage AST Boundary & %-Scale Verifier (src/lib/harness/math-verifier.ts)"]
  Verifier --> GenUI["Zero-eval Safe Formula AST Engine + Math Verified Badge (src/lib/genui-engine.ts)"]
  CG --> GenUI
  CG --> Quant["Seeded Quant Engine (src/lib/quant-pro.ts: 1,000-Path Block-Bootstrap MC, VaR/CVaR)"]

  GenUI --> Shell
  Quant --> Shell
  A2UI --> Shell
```

---

## Frontend Architecture & Pro Trading UX

- **Unified Design Tokens (`src/app/globals.css`):** Standardized `:root` + Tailwind `@theme inline` tokens — matte obsidian surfaces (`--surface-0` `#090b10` → `--surface-3` `#1d2536`), matte off-white Black-Grid canvas for Board mode, unified structural `--border` (`rgba(255,255,255,0.08)`), single sky brand `--accent` (`#38bdf8`), strict semantic `--up` (`#22c55e`) / `--down` (`#ef4444`) reserved exclusively for prices/orders/PnL, consistent `:focus-visible` keyboard rings, and strict `>=11px` minimum typography scale across the entire UI.
- **TradingView-Grade Pro Chart (`src/components/terminal/TradingViewChart.tsx`, `src/components/terminal/chart/*`):**
  - Built on `lightweight-charts` with a dedicated left **Drawing Rail** (`ChartDrawingOverlay.tsx`: trendline, horizontal level, price range measurement, magnet/clear controls), **`fx` Technical Indicators** (`indicators.ts`: SMA 20/50, EMA 9/21, Bollinger Bands 20×2, VWAP, plus native **RSI-14** sub-pane), smooth wheel zoom, `%` / `log` / `Auto` scale modes, and 1-click **PNG chart export**.
- **Battle-Tested UI & State Primitives:**
  - `dockview` (`.dockview-theme-daneon`: 32px tab headers, 1px splitters, tabular-nums, zero glow) for the primary tiling workspace.
  - `@radix-ui/react-{popover,tooltip,dropdown-menu,dialog,tabs}` + `cmdk` for accessible portaled popovers, `⌘K` sortable market picker (`aria-sort` + `th[scope="col"]`), `/` slash command palette, and reliable outside-click dismissal even over React Flow's `d3-zoom` canvas.
  - `zustand` (`src/store/workbenchStore.ts`) + `@tanstack/react-query` (`src/components/Providers.tsx`) + `sonner` toast notifications.
  - **Centralized 1s Live Tick Hub (`src/lib/live-tick-hub.ts`):** Ref-counted per-mint subscriber hub backed by `useSyncExternalStore` that automatically pauses polling when `document.visibilityState === "hidden"` or subscriber count drops to zero.
  - **Consolidated Data Transparency (`src/components/ui/ProvenancePopover.tsx` & `PanelState.tsx`):** Every data pane exposes a single `24×24` `ⓘ` provenance button listing clickable CoinGecko / GeckoTerminal / Solscan / Jupiter verification links with live `"Updated Xs ago"` timestamps, paired with a global **`Powered by CoinGecko API`** attribution bar and uniform `loading` / `empty` / `error` / `stale` states with retry.
- **Clean Modular Codebase:**
  - `src/panels/*` (`PanelRenderer`, `terminal/TerminalPanel`, `compare/ComparePanel`, `whale/WhalePanel`, `genui/GenUiPanel`, `quant/QuantPanel`) — shared panel components rendered identically inside Dockview panes and Whiteboard nodes.
  - `src/components/workbench/right/*` (`RightSidebar`, `RightAiChatPane`, `RightSavedPane`) — clean 2-tab (`AI` | `Lưu`) collapsible right drawer with session continuity, LLM call budget chip, and math audit metadata.
  - `src/lib/harness/*` (`session-store`, `quant-calculator`, `math-verifier`) + `src/lib/genui/*` (`types`, `intent`, `tools`, `presets`, `materialize`, `heuristics`, `llm-planner`) + slim `src/lib/agent-genui.ts` orchestrator.

---

## How CoinGecko API Is Used

All CoinGecko requests execute **server-side** through Next.js 16 Route Handlers (`x-cg-pro-api-key` never leaves the server), protected by in-memory TTL caches, Vercel edge `Cache-Control` (`s-maxage` + `stale-while-revalidate`) headers, and automatic public GeckoTerminal fallback (`COINGECKO_API_TIER=auto`).

| Live App Route | CoinGecko / GeckoTerminal Upstream Endpoint(s) | Pro-Exclusive / Special Features | Caching & Role |
| :--- | :--- | :--- | :--- |
| `GET /api/pools` (`src/lib/coingecko.ts`) | `GET /onchain/pools/megafilter?networks=solana&sort=h24_volume_usd_desc&reserve_in_usd_min=50000`, `/onchain/networks/solana/trending_pools`, `/onchain/search/pools?network=solana` | **Pro-exclusive `/pools/megafilter`** for liquidity-screened Solana pools (falls back to `/networks/solana/pools`) | `60s` memory TTL · `s-maxage=20, swr=40` — Watchlist, `⌘K` picker, and Agent pool discovery |
| `GET /api/terminal/candles` | `GET /onchain/networks/solana/pools/{pool}/ohlcv/{minute\|hour\|day}?aggregate={1\|5\|15\|1\|4\|1}` | Live multi-timeframe OHLCV (`1m`, `5m`, `15m`, `1h`, `4h`, `1d`) | `30s–120s` TTL · `s-maxage=15, swr=30` — TradingView Pro candlesticks, `fx` indicators, RSI-14 & mini-charts |
| `GET /api/terminal/pool-full` | `GET /onchain/networks/solana/pools/{pool}?include=base_token,quote_token,dex` + `GET /coins/{id}?localization=false&tickers=false&market_data=true` | Merges live DEX pool telemetry (TVL, FDV, multi-window txns/vol) with CoinGecko Coin Overview (ATH/ATL, rank, description, links) | `30s`/`60s` TTL · `s-maxage=15, swr=30` — `About & Tokenomics` tab & Order-Flow stats |
| `GET /api/terminal/trades-holders` | `GET /onchain/networks/solana/tokens/{mint}/top_holders?holders=40`, `/pools/{pool}/trades`, `/tokens/{mint}/pools` | **Pro-exclusive `/tokens/{mint}/top_holders`** (falls back to Solana RPC `getTokenLargestAccounts`) | `30s`/`90s` TTL · `s-maxage=10, swr=20` — `Transactions`, `Top Holders`, and `Pools & Markets` tabs |
| `GET /api/terminal/markets` | `GET /coins/markets?vs_currency=usd&category=solana-ecosystem&per_page=40&sparkline=true&price_change_percentage=1h,24h,7d` | Live Solana Ecosystem, RWA & Meme market screener with 7-day sparklines | `60s` TTL · `s-maxage=20, swr=40` — `⌘K` screener table & `Solana Screener` tab |
| `GET /api/terminal/compare` | Parallel pool discovery + 15m OHLCV (`36` bars) + CoinGecko token info + Solana RPC | Computes live **Wilder RSI-14**, Vol/TVL, Top-10 Holders & Token-2022 badges across 2–4 tokens or `ai-meme` / `rwa` / `top` presets | `30s` TTL · `s-maxage=15, swr=30` — `/compare` & `/ai-meme` multi-token grid |
| `GET /api/terminal/cross-intel` | Parallel 15m OHLCV (`48` bars) + live trades tape + CoinGecko coin overview | Detects Top-3 volatility/volume spike candles, aggregates Top-3 net-accumulating whale makers, and links verifiable catalysts | `30s` TTL · `s-maxage=20, swr=40` — `/whale` cross-tab spike radar |
| `GET /api/solana-wallet` (`src/lib/solana-wallet-rpc.ts`) | `GET /simple/token_price/solana?contract_addresses=...`, `/onchain/simple/networks/solana/token_price/{mints}`, `/onchain/networks/solana/tokens/multi/{mints}` | **Pro batch `/simple/token_price/solana`** + unknown-mint metadata enrichment | `30s` TTL — live USD valuation of SPL & Token-2022 mainnet wallet holdings |
| `GET /api/quant` & `POST /api/whiteboard-plan` | Server-side `fetchPoolOhlcv90d` (`90d` daily OHLCV) & `fetchTokenSafetyAndTrades` via `src/lib/coingecko.ts` | Feeds 90d volatility `σ`, Block-Bootstrap Monte Carlo, RWA Basket backtests, and Agentic Math-Verification Harness evidence tools | `120s` internal TTL · IP rate-limited (`24 req/min`) + stateful session continuity |

---

## Solana Mainnet Integration & Backend Hardening

| Solana / Execution Route | What It Executes Live on Solana Mainnet | Security & Reliability Guarantees |
| :--- | :--- | :--- |
| **`POST /api/jupiter-simulate`** (`src/lib/jupiter-simulate.ts`) | Fetches a live Jupiter v1 quote + serialized `VersionedTransaction` (`dynamicComputeUnitLimit: true`, `wrapAndUnwrapSol: true`, `prioritizationFeeLamports: "auto"`), then executes **real Solana Mainnet JSON-RPC `simulateTransaction`** (`encoding: "base64"`, `sigVerify: false`, `replaceRecentBlockhash: true`, `commitment: "processed"`) across RPC failover candidates. Returns live **Slot**, **Compute Units (`CU`)**, decoded **CPI Programs** (Jupiter v6, Orca Whirlpool, Raydium CLMM/CPMM/AMM, Meteora DLMM, SPL Token, Token-2022, ComputeBudget, etc.), and raw **BPF execution logs**. | Supports **1-click Public Dry-Run** (`PUBLIC_DRY_RUN_SIGNER`) OR **Connected Wallet** mode with **0 signing and 0 gas**; hostname-only RPC labels (never leaks RPC API keys); `Cache-Control: no-store`; Zod input validation (`HTTP 400` on invalid mints/amounts). |
| `GET /api/solana-intel` (`src/lib/solana-onchain.ts`) | Calls Mainnet `getAccountInfo` (`jsonParsed`) to classify `SPL Token` vs **Token-2022** extensions (`permanentDelegate`, `transferFeeConfig`, `mintAuthority`, `freezeAuthority`) and `getTokenLargestAccounts` for on-chain top-holder concentration. | Server-side RPC failover (`SOLANA_RPC_URL` → `api.mainnet-beta.solana.com` → `solana-rpc.publicnode.com`). |
| `GET /api/solana-wallet` (`src/lib/solana-wallet-rpc.ts`) | Connects browser wallets (**Phantom**, **Solflare**, **Backpack**) or inspects any Mainnet base58 pubkey (including 1-click watch wallets like `toly.sol`) via parallel `getBalance` + dual `getTokenAccountsByOwner` (SPL + Token-2022) and launches a custom wallet stress Micro-App in 1 click. | Read-only RPC inspection; never requests private keys or blind signatures. |
| `GET /api/terminal/tick`, `GET /api/jupiter-quote`, `POST /api/jupiter-swap` | Coalesced 1s Jupiter slot ticks, live multi-hop route quotes vs single-pool AMM impact, and unsigned `VersionedTransaction` swap preparation for client-side wallet signing. | Per-mint in-flight promise coalescing + `900ms` shared cache + `Cache-Control: public, s-maxage=1, stale-while-revalidate=2`. |
| `POST /api/whiteboard-plan` (`src/lib/rate-limit.ts`) | Sliding-window IP rate limiter (`24 req/min` per client IP returning `HTTP 429` with `Retry-After`) + `2,000`-character prompt guard (`HTTP 400`) + stateful `sessionId` harness tracking. | Legacy retired routes removed cleanly; strict Zod schema validation on every request body. |

---

## Math-Verified Agentic GenUI Harness & Google A2UI v1.0

1. **Stateful Harness Sessions (`src/lib/harness/session-store.ts`):** Bounded server-side LRU/TTL session store (`MAX_SESSIONS = 200`, `SESSION_TTL_MS = 30m`) remembering verified live pool facts, deterministic quant calculations, `lastMathAudit`, `turnCount`, and `cumulativeLlmCalls` across multi-turn follow-ups (`update_genui`).
2. **Deterministic Closed-Form Quant Calculator Tool (`src/lib/harness/quant-calculator.ts`):** Exposed to the planner as `compute_quant_math` across **5 exact financial models** — `clmm_lp` (exact Uniswap V3 capital efficiency, virtual liquidity `L`, concentrated vs full-range 2x IL, shock scenarios), `borrow_liquidation` (Health Factor, Liquidation Price, safety drop buffer, USD/VND net carry), `dca_vs_savings` (share accumulation vs monthly compounding savings), `spot_lp_split`, and `rwa_yield` — returning exact closed-form numbers plus `formulasUsed`.
3. **5-Stage Zero-`eval` AST Boundary & `%`-Scale Formula Verifier (`src/lib/harness/math-verifier.ts` & `src/lib/genui-engine.ts`):**
   - Custom recursive-descent tokenizer, parser, and AST evaluator (**zero `eval`, zero `new Function`**), rejecting `.`, quotes, `;`, assignment `=`, and forbidden globals (`constructor`, `prototype`, `window`, `globalThis`, `process`), capped at **300 tokens** and **40 AST depth**, with **14 safe built-ins** and **16 live CoinGecko market variables**.
   - Every generated or updated `genui-app` spec passes **5 automated checks**: (1) AST & safe symbol validation, (2) multi-point boundary sweep (`defaults`, `all-min`, `all-max`, per-input min/max flips) catching raw divisor `/ 0` and `sqrt`/`log`/`exp`/`pow` domain overflows, (3) `%`-unit scale trap detection catching `capital * apy` and `1 +/- apy` without `/ 100`, (4) KPI sensitivity check rejecting dead hardcoded outputs, and (5) financial sanity bounds (`healthFactor > 0`, scenario-table row variance).
   - **Strict Budget Guard (`MAX_LLM_CALLS_PER_TURN = 3`):** Enforced inside `src/lib/genui/llm-planner.ts`; if a generated spec fails verification and budget remains, the harness triggers at most **1 targeted auto-repair turn** (`verify_formula_spec`), otherwise falls back to a verified deterministic spec.
   - **Interactive `✓ Math Verified` Audit Popover (`src/components/genui/DynamicGenUiRenderer.tsx`):** Every Micro-App renders its live `GenUiMathAudit` (`checksPassed / checksTotal`, boundary vectors tested, engine version, auto-repair indicator, and timestamp) so traders can audit every formula directly in the UI.
4. **Seeded Quantitative Engine (`src/lib/quant-pro.ts`) & Google A2UI v1.0 Bridge (`src/whiteboard/a2ui-bridge.ts`):** Deterministic `mulberry32` PRNG, **1,000-path circular block-bootstrap Monte Carlo** on real 90-day CoinGecko log-returns, 95% VaR/CVaR, Sharpe/Sortino, and spec-compliant Google A2UI v1.0 wire payloads (`createSurface`, `updateDataModel`, `updateComponents` with UAX #31 IDs) inspectable and exportable in the Right Sidebar's `Lưu` tab.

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
Open [http://localhost:3000](http://localhost:3000). Press `⌘K` to search live Solana markets, type `/` to run `/compare $SOL $ETH $JUP` or `/whale $SOL`, click **Simulate TX** inside the Jupiter Swap panel to run a real Solana Mainnet `simulateTransaction` dry-run with live BPF logs, flip `Lưới` ↔ `Bảng` to switch between Dockview Tiling and the Off-White Spatial Board, or click **Connect Wallet** → **toly.sol** to inspect live Solana Mainnet RPC holdings.

### 3. Tests, Lint & Production Build
```bash
pnpm test              # Vitest unit suite: 86/86 tests across 9 suites (zero live network calls)
pnpm run lint          # ESLint across the full codebase (0 errors, 0 warnings)
pnpm exec tsc --noEmit # Strict TypeScript type-check (0 errors)
pnpm run build         # Production Next.js 16 build
pnpm run start         # Run production server
```

| Test Suite | Tests | Coverage |
| :--- | :---: | :--- |
| `src/lib/__tests__/quant-pro.test.ts` | **16** | Seeded `mulberry32` PRNG, exact CLMM valuation, 1,000-path block-bootstrap Monte Carlo, multi-asset timestamp alignment, VaR/CVaR, correlation matrix, and `/api/quant` validation |
| `src/lib/__tests__/genui-engine.test.ts` | **14** | Safe zero-`eval` AST evaluator, security blocks, token/depth limits, LLM normalization, 8 `en-US` formats (incl. VND), per-row/per-point `computed` sweeps, `update_genui` carry-over, fallback specs, and null-pool resilience |
| `src/lib/__tests__/harness-math-verifier.test.ts` | **12** | All 5 deterministic `computeQuantMath` financial models, 5-stage AST boundary & `%`-scale trap verifier (`capital * apy`, `pow(1 + apy, years)`, `min=0` div-by-zero, `sqrt`/`exp` overflows, dead KPIs, unknown vars), all built-in fallback specs (5/5), session LRU/TTL persistence, strict `MAX_LLM_CALLS_PER_TURN = 3` guard, and mocked auto-repair loop |
| `src/lib/__tests__/jupiter-simulate.test.ts` | **11** | CPI program extraction from Solana BPF logs, simulation error summaries (`InsufficientFunds`, slippage `6001`, `AnchorError`), Zod schema validation, RPC candidate failover & hostname sanitization, and `POST /api/jupiter-simulate` HTTP 400 guards |
| `src/lib/__tests__/commands.test.ts` | **9** | Wilder RSI-14 calculation, `/` slash-command parsing (`/compare`, `/ai-meme`, `/whale`, `/save`, `/load`, `/reset`), VI/EN natural fast-path detection with bespoke guardrails, and SSR-safe workspace persistence |
| `src/lib/__tests__/rate-limit.test.ts` | **7** | Sliding-window IP rate limiter, window expiry reset, separate IP bucket isolation, bounded pruning, client IP header parsing, and prompt-length input guard |
| `src/lib/__tests__/a2ui-bridge.test.ts` | **6** | Google A2UI v1.0 `createSurface`/`updateDataModel`/`updateComponents` serialization, UAX #31 ID sanitization & collision deduplication, `genui-app`/`custom-calc`/`pool-root` bindings, and Dagre non-overlap (`LR` & `TB`) |
| `src/lib/__tests__/agent-genui-intent.test.ts` | **6** | Zero-network VI/EN intent classification (compare, whale, borrow/leverage, DCA, RWA basket, LP), parameter extraction, deterministic GenUI builder formula validation, `update_genui` materialization, and JSON extraction |
| `src/lib/__tests__/chart-indicators.test.ts` | **5** | Pure TradingView chart technical indicator series (`SMA`, `EMA`, `Bollinger Bands`, `VWAP`, and Wilder `RSI-14` sub-pane math) with deterministic boundary verification |
| **Total** | **86** | **9 / 9 suites passing · 100% deterministic · 0 live network or LLM calls** |

---

## Attribution

- Powered by **[CoinGecko API](https://www.coingecko.com/en/api/)** (CoinGecko Analyst Pro & Onchain DEX API) and **[GeckoTerminal](https://www.geckoterminal.com/)** for live Solana pool discovery, OHLCV candlesticks, top holders, trades, token metadata, and ecosystem market data.
- Powered by **[Jupiter Swap API v1](https://station.jup.ag/)** and **Solana Mainnet JSON-RPC** (`simulateTransaction`, `getAccountInfo`, `getTokenAccountsByOwner`, `getTokenLargestAccounts`) for live multi-hop routing, unsigned `VersionedTransaction` execution, and on-chain dry-run simulation.
