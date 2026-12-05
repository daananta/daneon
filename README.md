# DaNeon `[10 Ne]`

**Solana Pre-Trade Risk Verdict, Mainnet-Verified Paper/Real Execution & Math-Verified Generative UI Terminal**

> Built for **Long Tail: a CoinGecko API Hackathon on Solana** — *Track: Trading & Financial Markets*

---

## Hackathon Track Rubric Alignment (`Trading & Financial Markets`)

| Judging Dimension | Shipped DaNeon `[10 Ne]` Capabilities | Verifiable Proof in Codebase |
| :--- | :--- | :--- |
| **CoinGecko API Depth, Hygiene & Attribution** | Server-side **CoinGecko Analyst Pro** integration across Pro Onchain DEX pools (`/pools/megafilter`), multi-TF OHLCV, Pool-Full metadata + Coin Overview, Top Holders (`/tokens/{mint}/top_holders`), Live Trades, Multi-Token Compare, Ecosystem Screener, and batch wallet valuation — protected by **homograph/impersonator/wash-trade/spoofed-TVL pool hygiene** (blocking Armenian/Cyrillic/Cherokee spoofs like `ՍЅᎠТ/ՍЅᎠТ`, `$477B` fake TVL pools, and off-peg scams), **15s CoinGecko fallback cache**, persistent **`Powered by CoinGecko API`** footer, and consolidated `ⓘ` **`ProvenancePopover`** verification links on every pane. | `src/lib/coingecko.ts`, `src/lib/solana-onchain.ts`, `src/app/api/{pools,terminal/*,solana-wallet,quant}/route.ts`, `src/components/ui/ProvenancePopover.tsx`, `src/components/workbench/DaNeonWorkbench.tsx` |
| **Top-Bar `$1,000` Demo Mode & 7-Protocol Solana Execution** | **Chế độ Demo (`$1,000 USDC`)** directly in the Top Header Bar next to `Kết nối ví` (pre-funded `$1,000` virtual balance, 1-click Reset `$1K` & Live Wallet switcher): clean exchange-grade 2-way `Mua`/`Bán` (`Buy`/`Sell`) powered by live **`POST /api/jupiter-simulate`** (`Mainnet Slot` + `Compute Units` logged in Order History), danger-token confirmation guard, real-time 1s ticking PnL, and `VersionedTransaction.deserialize` for real Phantom/Solflare/Backpack signing. Plus **`POST /api/protocol-simulate`** executing live Solana Mainnet verification & dry-runs across **7 protocols** (**Solana RPC Audit**, **Jupiter v6**, **Orca Whirlpool**, **Raydium CLMM**, **Meteora DLMM**, **Kamino Lend**, **Jito Stake Pool**), instant 5-criteria **Pre-Trade Verdict** (canonical `SOL/USDC` `100/100 SAFE`, rug/homograph hard-capped `<=15–25/100 DANGER`), and live Mainnet Wallet Inspector. | `src/components/workbench/DemoAccountButton.tsx`, `src/lib/paper-wallet.ts`, `src/lib/protocol-simulate.ts`, `src/app/api/protocol-simulate/route.ts`, `src/lib/jupiter-simulate.ts`, `src/app/api/jupiter-simulate/route.ts`, `src/panels/execution/ExecutionFlowPanel.tsx`, `src/components/terminal/TerminalRightStats.tsx`, `src/lib/solana-wallet-rpc.ts` |
| **Math-Verified Agentic GenUI → Execution Pipeline** | Zero hallucinated finance math: ultra-short prompts (*`"Vào $2k con này an toàn không?"`*) emit a 3-slider Verdict Micro-App; LP/IL prompts emit exact closed-form Uniswap V3 / Orca Whirlpool **CLMM LP vs HODL** (`IL ≤ 0` everywhere, realistic concentration-calibrated APR `<=180%`); multi-step strategy prompts synthesize linked **`[genui-app, execution-flow]`** tabs where dragging any GenUI slider updates downstream Jupiter/Orca/Raydium/Meteora/Kamino/Jito step amounts live, plus 1-click **`Áp dụng $X vào Swap`**. Backed by stateful LRU/TTL sessions, 5-mode closed-form `quant-calculator`, **5-Stage Zero-`eval` AST + Jensen IL (`IL ≤ 0`) Verifier** (`MAX_LLM_CALLS_PER_TURN = 3`), `✓ Math Verified` audit popover, and **Google A2UI v1.0**. | `src/lib/execution-flow.ts`, `src/lib/harness/{session-store,quant-calculator,math-verifier}.ts`, `src/lib/genui-engine.ts`, `src/lib/genui/{intent,llm-planner,tools,presets,materialize,heuristics}.ts`, `src/panels/genui/GenUiPanel.tsx`, `src/components/genui/DynamicGenUiRenderer.tsx`, `src/whiteboard/a2ui-bridge.ts` |
| **Arc/Raycast Pro Trading Terminal UX** | **3-Zone Zero-Clutter Top Bar** (`CoinPickerDropdown` `⌘K` with live Jupiter tick sync & `⚠ SPOOF` alerts + Center Hero **Quick-Ask Bar** + `VI \| EN` / Wallet / `✨ AI`); **Arc/Raycast `Tab mới` (`New Tab`)** direct `+` launcher with uniform closeable center tabs (auto-spawning `Tab mới` when empty) and in-place coin/slash/AI tab morphing; **side-by-side docked `DaNeon AI` sidebar** (0 overlap over `Phán quyết & Swap`); **Pro Chart** with Decibel-style floating drawing selection/delete toolbar & native **RSI-14**; permanently locked **3-tab Bottom Explorer** (`Transactions \| Top Holders \| Pools`) with `• • •` resize bar & 1-click snap chevron; **5-min idle auto-pause** + Vercel `maxDuration = 60` readiness. | `src/components/workbench/{DaNeonWorkbench,DockviewWorkspace,CoinPickerDropdown}.tsx`, `src/panels/new-tab/NewTabPanel.tsx`, `src/components/workbench/right/{RightSidebar,RightAiChatPane}.tsx`, `src/components/terminal/{TradingViewChart,TerminalBottomTabs}.tsx`, `src/lib/live-tick-hub.ts` |

---

## Why DaNeon Is Different

Most crypto tools force traders to juggle noisy dashboards, spoofed DEX pairs, or chatbots that hallucinate DeFi math without ever touching on-chain state. **DaNeon `[10 Ne]`** unites risk intelligence, math-verified Generative UI, and real Solana Mainnet execution inside one laser-focused terminal (`VI | EN` bilingual, Vietnamese default):

1. **Top-Bar Demo Mode (`$1,000 USDC`) + Real Wallet `VersionedTransaction`:**
   - Every user starts immediately with a pre-funded **`Demo $1,000`** account right in the Top Bar next to **`Kết nối ví`** (persisted safely in `localStorage` with 1-click Reset `$1K` and switch to Live Wallet signing real `VersionedTransaction.deserialize(txBytes)`).
   - **Clean 2-Way Execution Backed by Real Mainnet Quotes:** Every `Mua` (`Buy`) and `Bán` (`Sell`) executes against live **`POST /api/jupiter-simulate`** on Solana Mainnet — logging exact **Mainnet Slot** & **Compute Units** inside Order History, guarding `🔴 NGUY HIỂM` tokens behind an explicit confirmation step, and ticking portfolio PnL every second via `useLiveMintTick`.
2. **Multi-Tab Generative UI → 7-Protocol Solana Execution Pipeline (`POST /api/protocol-simulate`):**
   - Ask any strategy (*`"Chia $4,000: 70% NVDAx + 30% Vàng PAXG, tạo Micro-App phòng thủ và luồng hoán đổi Jupiter"`* or *`"Mô phỏng cung cấp thanh khoản LP $5,000 vào pool SOL/USDC khoảng ±15% trong 30 ngày, tính rõ Impermanent Loss, phí LP và so sánh với HODL"`*) to launch a **Math-Verified Micro-App** paired with a linked **`ExecutionFlowPanel`**.
   - **Live Cross-Tab Slider Sync & 1-Click Swap Bridge:** Dragging sliders in the GenUI Micro-App dynamically recalculates every execution step's USD notional and CLMM price range via AST formulas, while **`Áp dụng $X vào Swap`** pushes the exact live capital straight into the Right Jupiter Swap panel.
   - **Real 7-Protocol On-Chain Simulation:** Click **`Chạy mô phỏng toàn bộ luồng`** (`Simulate All Steps`) or simulate step-by-step across **Solana RPC Audit**, **Jupiter v6**, **Orca Whirlpool**, **Raydium CLMM**, **Meteora DLMM**, **Kamino Lend**, and **Jito Stake Pool** — returning verified Mainnet Program IDs, Slots, Compute Units, V3 LP deposit splits, Solscan links, and collapsible On-Chain BPF logs.
3. **Homograph, Wash-Trade & Impersonator Pool Hygiene (`SOL/USDC` `100/100 SAFE`):**
   - `normalizeConfusableSymbol` + `detectTokenImpersonation` + `classifyPoolHygiene` automatically strip Armenian/Cyrillic/Cherokee homoglyphs (e.g. `ՍЅᎠТ/ՍЅᎠТ`), `$477B` spoofed-TVL pools, wash-trade pools, and off-peg clones from curated market lists while tagging explicit address searches with **`⚠ GIẢ MẠO` / `⚠ SPOOF`** and hard-capping impersonators/rugs at **`<=15–25/100 DANGER`**.
   - Canonical native **`SOL/USDC`** passes all 5 checks cleanly (**`100/100 · AN TOÀN · ✓ Đạt 5/5`**), while regulated Token-2022 RWAs (`NVDAx`, `PAXG`) surface clear `PermanentDelegate` compliance custody context.
4. **Arc/Raycast `Tab mới` + Side-by-Side Docked `DaNeon AI` + Production Quota Guards:**
   - Clicking **`+`** opens a clean minimalist **Arc/Raycast `Tab mới` (`New Tab`)** with an autofocused Coin/AI/Slash bar and 8 curated verified Solana pairs — choosing a coin, slash command, or AI prompt **morphs that exact tab in-place** with zero stray tabs. All center tabs are uniformly closeable (`×`), automatically spawning a fresh `Tab mới` when empty, while Right **`Phán quyết & Swap`** and Bottom **`Giao dịch & Ví`** stay locked.
   - **`DaNeon AI`** docks cleanly side-by-side (`relative flex-sibling`, zero overlap over `Phán quyết & Swap`), showing concise 1–2 sentence replies with collapsible **`✓ Đạt X/5 tiêu chí`** and **`Kiểm chứng toán (5/5) · Chi tiết`** disclosures.
   - **Production Quota & Vercel Readiness:** `live-tick-hub.ts` pauses automatically when hidden or after **5 minutes idle** (with exponential error backoff), `/api/terminal/tick` caches CoinGecko Pro fallbacks for **15 seconds**, and all long-running Route Handlers export `export const maxDuration = 60`.

---

## Live Production Screenshots

### 1. Pro 3-Pane Solana Pre-Trade Verdict, Decibel Drawings & Live Mainnet Execution
*Zero-clutter 3-zone Top Bar with live-ticking `CoinPickerDropdown` (`⌘K`) and centered Quick-Ask bar, Pro Chart with Decibel-style floating drawing toolbar & native RSI-14, permanently locked 3-tab Bottom Explorer (`Giao dịch | Ví lớn | Pool DEX`) with `• • •` resize bar + snap chevron, and canonical `SOL/USDC` `100/100 SAFE` Pre-Trade Verdict beside Mainnet-verified Swap.*

![Pro 3-Pane Solana Pre-Trade Verdict & Execution Terminal](public/screenshots/01-dockview-dashboard.png)

### 2. Arc/Raycast `Tab mới` Launcher & Mainnet-Verified `$1,000` Paper Trading (`Demo $1,000`)
*Single-click `+` opens the minimalist Arc/Raycast `Tab mới` launcher (autofocused Coin/AI/Slash search + 8 verified clean Solana pairs) alongside the `$1,000 USDC` Paper Mode wallet executing 2-way Buy/Sell verified on Solana Mainnet (`Slot` + `CU`) with live-ticking unrealized PnL.*

![Arc/Raycast New Tab Launcher & Mainnet-Verified $1,000 Paper Mode](public/screenshots/02-new-tab-and-paper-mode.png)

### 3. Math-Verified GenUI Micro-App, Multi-Protocol Execution Flow & Side-by-Side Docked `DaNeon AI`
*Connected multi-tab workflow pairing a `5/5 Math Verified` GenUI Micro-App (`Áp dụng $X vào Swap` + `Mô phỏng luồng`) with the live Multi-Protocol Execution Pipeline (`Solana RPC`, `Jupiter v6`, `Orca`/`Raydium`/`Meteora`/`Kamino`/`Jito` Mainnet receipts + BPF logs) and the non-overlapping docked `DaNeon AI` sidebar.*

![GenUI Micro-App, Multi-Protocol Execution Flow & Docked DaNeon AI](public/screenshots/03-genui-execution-flow.png)

---

## System Architecture

```mermaid
flowchart LR
  User["Solana Trader / Quant"] --> Shell["Dockview Pro Terminal + Arc New Tab + Docked DaNeon AI"]
  Shell --> State["Zustand Store + React Query + 5m Idle-Paused 1s Tick Hub"]
  Shell --> Paper["$1,000 Mainnet-Verified Paper Wallet (src/lib/paper-wallet.ts)"]
  Shell --> A2UI["Google A2UI v1.0 Serializer (src/whiteboard/a2ui-bridge.ts)"]
  Shell --> API["Vercel-Hardened Next.js 16 Route Handlers (maxDuration = 60)"]

  API --> CG["CoinGecko Analyst Pro API (15s Fallback Cache + Hygiene Filter)"]
  API --> RPC["Solana Mainnet JSON-RPC (Token-2022, Wallet RPC, simulateTransaction)"]
  API --> Proto["7-Protocol Simulator (/api/protocol-simulate: RPC, Jupiter, Orca, Raydium, Meteora, Kamino, Jito)"]
  API --> Harness["Agentic Math-Verification Harness (MAX_LLM_CALLS_PER_TURN = 3)"]

  Proto --> RPC
  Proto --> JUP["Jupiter Swap v1 API (Quotes, VersionedTransaction, Dry-Run)"]
  Paper --> JUP

  Harness --> Session["Bounded LRU/TTL Session Store (src/lib/harness/session-store.ts)"]
  Harness --> Tools["6 Agent Tools (Pools, Risk, Jupiter, 90d Vol, compute_quant_math, verify_formula_spec)"]
  Tools --> CG
  Tools --> RPC
  Tools --> JUP
  Tools --> Calc["Closed-Form Quant Calculator (src/lib/harness/quant-calculator.ts)"]

  Harness --> Verifier["5-Stage AST + Jensen IL Verifier (src/lib/harness/math-verifier.ts)"]
  Verifier --> GenUI["Zero-eval Safe Formula AST Engine (src/lib/genui-engine.ts)"]
  GenUI --> Flow["Live Slider-Synced Execution Flow (src/lib/execution-flow.ts)"]
  Flow --> Proto
  GenUI --> Shell
  Flow --> Shell
  A2UI --> Shell
```

---

## Frontend Architecture & Design System

- **Unified Design Tokens (`src/app/globals.css`):** Standardized `:root` + Tailwind `@theme inline` tokens — matte obsidian surfaces (`--surface-0` `#090b10` → `--surface-3` `#1d2536`), unified structural `--border` (`rgba(255,255,255,0.08)`), single sky brand `--accent` (`#38bdf8`), strict semantic `--up` (`#22c55e`) / `--down` (`#ef4444`) reserved exclusively for prices/orders/PnL/verdict states, consistent `:focus-visible` keyboard rings, and strict `>=11px` minimum typography scale across the entire UI.
- **Arc/Raycast Dockview Workspace (`src/components/workbench/DockviewWorkspace.tsx` & `src/panels/new-tab/NewTabPanel.tsx`):** Persisted under `daneon_dock_layout_v3` with automatic self-healing for the permanently locked utility panes (`dock_stats` `Phán quyết & Swap` and `dock_trades` `Giao dịch & Ví`), direct single-click `+` launching **`Tab mới`**, uniform closeable center tabs (`node:*` with `×`, auto-spawning `Tab mới` when empty), permanent bottom `• • •` resize sash (`minimumHeight: 42`), and 1-click snap chevron (`compact 44px` ↔ `normal 34%` ↔ `tall 56%`).
- **Side-by-Side Docked `DaNeon AI` Sidebar (`src/components/workbench/right/*`):** Real flex-sibling sidebar (`w-[336px] xl:w-[356px]`, zero overlap over `Phán quyết & Swap`) fed by both the Top Bar Quick-Ask bar and in-place `Tab mới` prompts, rendering concise 1–2 sentence replies with collapsible **`✓ Đạt X/5 tiêu chí`** (separating warnings from hard fails) and **`Kiểm chứng toán (5/5) · Chi tiết`** disclosures.
- **Interactive Decibel-Style Chart Drawings (`src/components/terminal/chart/*`):** Wide `16px` transparent SVG hit-targets with pointer capture over `lightweight-charts`, draggable blue anchor handles persisted in `localStorage`, and a canvas-clamped floating selection toolbar (`data-testid="drawing-floating-toolbar"`) with 5 preset colors, `1–3px` stroke width, Solid/Dashed toggle, Lock/Unlock, and 1-click Delete (`data-testid="drawing-delete-btn"`).
- **Idle-Aware 1s Live Tick Hub (`src/lib/live-tick-hub.ts`) & Data Provenance (`ProvenancePopover.tsx`):** Ref-counted `useSyncExternalStore` price hub synced across Top Bar `CoinPickerDropdown`, Pro Chart, and Paper Portfolio PnL — automatically pausing when hidden or after **5 minutes idle** with exponential error backoff, paired with single `ⓘ` provenance popovers and the persistent **`Powered by CoinGecko API`** status bar.

---

## How CoinGecko API Is Used

All CoinGecko requests execute **server-side** through Next.js 16 Route Handlers (`x-cg-pro-api-key` never leaves the server), protected by in-memory TTL caches, Vercel edge `Cache-Control` (`s-maxage` + `stale-while-revalidate`) headers, pool hygiene filtering, and automatic public GeckoTerminal fallback (`COINGECKO_API_TIER=auto`).

| Live App Route | CoinGecko / GeckoTerminal Upstream Endpoint(s) | Pro-Exclusive / Special Features | Caching & Role |
| :--- | :--- | :--- | :--- |
| `GET /api/pools` (`src/lib/coingecko.ts`) | `GET /onchain/pools/megafilter?networks=solana&sort=h24_volume_usd_desc&reserve_in_usd_min=50000`, `/onchain/networks/solana/trending_pools`, `/onchain/search/pools?network=solana` | **Pro-exclusive `/pools/megafilter`** + `classifyPoolHygiene` (filters homographs, fake canonicals, wash trades, spoofed TVL) | `60s` memory TTL · `s-maxage=20, swr=40` — `⌘K` picker, `Tab mới` Top 8, and Agent discovery |
| `GET /api/terminal/candles` | `GET /onchain/networks/solana/pools/{pool}/ohlcv/{minute\|hour\|day}?aggregate={1\|5\|15\|1\|4\|1}` | Live multi-timeframe OHLCV (`1m`, `5m`, `15m`, `1h`, `4h`, `1d`) | `30s–120s` TTL · `s-maxage=15, swr=30` — TradingView Pro candlesticks, `fx` indicators, RSI-14 & mini-charts |
| `GET /api/terminal/pool-full` | `GET /onchain/networks/solana/pools/{pool}?include=base_token,quote_token,dex` + `GET /coins/{id}?localization=false&tickers=false&market_data=true` | Merges live DEX pool telemetry (TVL, FDV, multi-window txns/vol) with CoinGecko Coin Overview | `30s`/`60s` TTL · `s-maxage=15, swr=30` — Pre-Trade Verdict stats & Pool details disclosure |
| `GET /api/terminal/trades-holders` | `GET /onchain/networks/solana/tokens/{mint}/top_holders?holders=40`, `/pools/{pool}/trades`, `/tokens/{mint}/pools` | **Pro-exclusive `/tokens/{mint}/top_holders`** (falls back to Solana RPC `getTokenLargestAccounts`) | `30s`/`90s` TTL · `s-maxage=10, swr=20` — Bottom 3-tab explorer (`Transactions`, `Top Holders`, `Pools`) |
| `GET /api/terminal/markets` | `GET /coins/markets?vs_currency=usd&category=solana-ecosystem&per_page=40&sparkline=true&price_change_percentage=1h,24h,7d` | Live Solana Ecosystem, RWA & Meme market screener with 7-day sparklines | `60s` TTL · `s-maxage=20, swr=40` — `⌘K` sortable market picker |
| `GET /api/terminal/compare` | Parallel pool discovery + 15m OHLCV (`36` bars) + CoinGecko token info + Solana RPC | Live **Wilder RSI-14**, Vol/TVL, Top-10 Holders & Token-2022 badges (`maxDuration = 60`) | `30s` TTL · `s-maxage=15, swr=30` — `/compare` & `/ai-meme` multi-token grid |
| `GET /api/terminal/cross-intel` | Parallel 15m OHLCV (`48` bars) + live trades tape + CoinGecko coin overview | Top-3 volatility/volume spike candles, Top-3 net-accumulating whales & catalysts (`maxDuration = 60`) | `30s` TTL · `s-maxage=20, swr=40` — `/whale` spike radar |
| `GET /api/solana-wallet` (`src/lib/solana-wallet-rpc.ts`) | `GET /simple/token_price/solana?contract_addresses=...`, `/onchain/simple/networks/solana/token_price/{mints}`, `/onchain/networks/solana/tokens/multi/{mints}` | **Pro batch `/simple/token_price/solana`** + unknown-mint metadata enrichment (`maxDuration = 60`) | `30s` TTL — live USD valuation of SPL & Token-2022 mainnet wallet holdings |
| `GET /api/quant` & `POST /api/whiteboard-plan` | Server-side `fetchPoolOhlcv90d` (`90d` daily OHLCV) & `fetchTokenSafetyAndTrades` via `src/lib/coingecko.ts` | Feeds 90d volatility `σ`, Block-Bootstrap Monte Carlo, CLMM LP vs HODL, and Agentic Harness (`maxDuration = 60`) | `120s` internal TTL · IP rate-limited (`24 req/min`) + stateful session continuity |

---

## Solana Mainnet Integration & Backend Hardening

| Solana / Execution Route | What It Executes Live on Solana Mainnet | Security & Reliability Guarantees |
| :--- | :--- | :--- |
| **`POST /api/protocol-simulate`** (`src/lib/protocol-simulate.ts`) | Multi-protocol Mainnet execution simulator across **7 protocols**: `solana-audit` (5-criteria RPC + impersonation check), `jupiter` (Jupiter v6 quote + swap + `simulateTransaction`), `orca` / `raydium` / `meteora` (on-chain pool owner `getAccountInfo` + base-leg Jupiter dry-run + exact V3 deposit split), `kamino` (Kamino Lend `KLend2g3...` RPC verify + collateral leg dry-run), and `jito` (Jito Stake Pool `SPoo1Ku8...` verify + `JitoSOL` dry-run). | `export const maxDuration = 60`; rate-limited (`30 req/min`); strict Zod validation; zero mock data; returns live Mainnet Slot, Compute Units, verified Program ID, Solscan links, and raw BPF logs. |
| **`POST /api/jupiter-simulate`** (`src/lib/jupiter-simulate.ts`) | Powers both **Ví Demo `$1,000` Paper Trading** and **Ví thật Dry-Run**: fetches live Jupiter v1 quote + `VersionedTransaction` and executes real Solana Mainnet `simulateTransaction` across RPC failover candidates, returning live **Slot**, **CU**, `outAmount`, decoded **CPI Programs**, and raw **BPF logs**. | `export const maxDuration = 60`; **0 signing & 0 gas** in Public Dry-Run or Paper Mode; hostname-only RPC labels; high-impact `>=10%` warning guard; `Cache-Control: no-store`. |
| `GET /api/solana-intel` (`src/lib/solana-onchain.ts`) | Mainnet `getAccountInfo` (`jsonParsed`) for `SPL Token` vs **Token-2022** extensions (`permanentDelegate`, `transferFeeConfig`, `mintAuthority`, `freezeAuthority`), `getTokenLargestAccounts`, and unified 5-criteria **`evaluatePreTradeVerdict`** (`SOL/USDC` `100/100 SAFE`, impersonator/rug hard cap `<=15–25/100 DANGER`). | `export const maxDuration = 60`; server-side RPC failover (`SOLANA_RPC_URL` → `api.mainnet-beta.solana.com` → `solana-rpc.publicnode.com`). |
| `GET /api/solana-wallet` (`src/lib/solana-wallet-rpc.ts`) | Connects browser wallets (**Phantom**, **Solflare**, **Backpack**) or inspects any Mainnet base58 pubkey (including 1-click watch wallets like `toly.sol`) via parallel `getBalance` + dual `getTokenAccountsByOwner` (SPL + Token-2022) and launches bilingual VI/EN portfolio stress Micro-Apps. | `export const maxDuration = 60`; read-only RPC inspection; never requests private keys; real swaps deserialize via `VersionedTransaction.deserialize`. |
| `GET /api/terminal/tick`, `GET /api/jupiter-quote`, `POST /api/jupiter-swap` | Coalesced 1s Jupiter slot ticks (with **15s cache** on CoinGecko Pro fallbacks & client **5m idle auto-pause**), live multi-hop route quotes vs single-pool AMM impact, and unsigned `VersionedTransaction` swap builder. | Per-mint promise coalescing; `900ms` Jupiter cache + `15s` CoinGecko fallback cache; exponential error backoff on thin/scam mints. |
| `POST /api/whiteboard-plan` (`src/lib/rate-limit.ts`) | Sliding-window IP rate limiter (`24 req/min`, `HTTP 429` + `Retry-After`), `2,000`-char prompt guard (`HTTP 400`), stateful `sessionId` harness tracking, and multi-tab `[genui-app, execution-flow]` planning. | `export const maxDuration = 60`; strict Zod schema validation supporting `execution-flow` & `genui-app`. |

---

## Math-Verified Agentic GenUI Harness & Google A2UI v1.0

1. **Short Verdict, Exact V3 CLMM LP vs HODL & Multi-Tab Execution Flows:**
   - Short prompts (*`"Vào $2k con này an toàn không?"`*) emit a 3-slider Verdict Micro-App aligned with the Right Panel's `-20%` default stop-loss and real Jupiter slippage.
   - Unleveraged LP/IL prompts (*`"Mô phỏng cung cấp thanh khoản LP $5,000 vào pool SOL/USDC khoảng ±15% trong 30 ngày, tính rõ Impermanent Loss, phí LP và so sánh với HODL"`*) compute exact closed-form Uniswap V3 piecewise inventory math (`IL = 0%` at `0%` shock, strictly negative `IL < 0%` on every non-zero move, realistic concentration-calibrated APR `<=180%`, zero unrequested leverage).
   - Multi-step execution prompts automatically spawn paired **`[genui-app, execution-flow]`** tabs synchronized live via AST formulas (`resolveLiveStepMetrics`).
2. **Stateful Harness Sessions (`src/lib/harness/session-store.ts`):** Bounded server-side LRU/TTL store (`MAX_SESSIONS = 200`, `SESSION_TTL_MS = 30m`) retaining verified live pool facts, deterministic quant calculations, `lastMathAudit`, and cumulative LLM call counts across multi-turn `update_genui` edits.
3. **5-Stage Zero-`eval` AST Boundary, `%`-Scale, Mixed-Unit & Jensen IL Verifier (`src/lib/harness/math-verifier.ts` & `src/lib/genui-engine.ts`):**
   - Recursive-descent AST parser & evaluator (**zero `eval`, zero `new Function`**, 300-token & 40-depth caps) with automatic slider step alignment.
   - Runs **5 automated checks**: (1) AST & safe symbol validation, (2) multi-point boundary sweep catching `/ 0` and domain overflows, (3) `%`-unit scale trap & mixed-currency USD/VND `breakdown` sanitization, (4) KPI sensitivity rejecting hardcoded constants, and (5) financial sanity bounds including **Jensen's Inequality LP Impermanent Loss verification (`IL <= 0`)**.
   - **Strict Budget Guard (`MAX_LLM_CALLS_PER_TURN = 3`):** Enforced in `src/lib/genui/llm-planner.ts` with targeted verifier repair, exact auto-appended AST KPIs in chat replies, interactive **`✓ Math Verified`** audit popover, and **Google A2UI v1.0** serialization (`src/whiteboard/a2ui-bridge.ts`).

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
Open [http://localhost:3000](http://localhost:3000). Try **Ví Demo `$1,000`** (`Buy` & `Sell` verified live on Solana Mainnet), click **`+`** to open the Arc/Raycast **`Tab mới`**, or type `"Chia $4,000: 70% NVDAx + 30% Vàng PAXG, tạo Micro-App phòng thủ và luồng hoán đổi Jupiter"` into the Top Bar Quick-Ask bar to launch a synchronized GenUI Micro-App + Multi-Protocol Execution Flow and click **`Chạy mô phỏng toàn bộ luồng`**.

### 3. Tests, Lint & Production Build
```bash
pnpm test              # Vitest unit suite: 122/122 tests across 14 suites (zero live network calls)
pnpm run lint          # ESLint across the full codebase (0 errors, 0 warnings)
pnpm exec tsc --noEmit # Strict TypeScript type-check (0 errors)
pnpm run build         # Production Next.js 16 build (Vercel ready, maxDuration = 60)
pnpm run start         # Run production server
```

| Test Suite | Coverage |
| :--- | :--- |
| `src/lib/__tests__/quant-pro.test.ts` | Seeded `mulberry32` PRNG, exact CLMM valuation, 1,000-path block-bootstrap Monte Carlo, multi-asset timestamp alignment, VaR/CVaR, correlation matrix, and `/api/quant` validation |
| `src/lib/__tests__/genui-engine.test.ts` | Safe zero-`eval` AST evaluator, security blocks, token/depth limits, LLM normalization, 8 `en-US` formats (incl. VND), per-row/per-point `computed` sweeps, `update_genui` carry-over, and fallback resilience |
| `src/lib/__tests__/harness-math-verifier.test.ts` | All 5 deterministic `computeQuantMath` models, 5-stage AST boundary / `%`-scale / mixed-currency / Jensen IL (`IL <= 0`) verifier, slider step alignment, session LRU/TTL bounds, `MAX_LLM_CALLS_PER_TURN = 3`, and auto-repair loop |
| `src/lib/__tests__/jupiter-simulate.test.ts` | CPI program extraction from Solana BPF logs, simulation error summaries, Zod validation, RPC failover & hostname sanitization, and `POST /api/jupiter-simulate` guards |
| `src/lib/__tests__/protocol-simulate.test.ts` | Multi-protocol request schema validation across all 7 protocols (`solana-audit`, `jupiter`, `orca`, `raydium`, `meteora`, `kamino`, `jito`), exact V3 `computeClmmDepositPreview` conservation, deep link builder, and program ID registry |
| `src/lib/__tests__/execution-flow.test.ts` | `buildExecutionFlowFromGenUi` across Spot+LP, RWA+PAXG, Kamino Borrow, JitoSOL Staking, and Quick Verdict strategies + `resolveLiveStepMetrics` live cross-tab slider sync |
| `src/lib/__tests__/paper-wallet.test.ts` | `$1,000` Paper Portfolio lifecycle: initial balance, Mainnet-verified Buy/Sell accounting, weighted avg entry, live unrealized & realized PnL, overspend/oversell guards, and `$1,000` reset |
| `src/lib/__tests__/pretrade-verdict.test.ts` | Unified 5-criteria truth engine: canonical `SOL/USDC` `100/100 SAFE`, homograph `ՍЅᎠТ/ՍЅᎠТ` `<=15 DANGER`, fake `PAXG` `<=15 DANGER`, Token-2022 RWA `NVDAx` custody context, and warn-vs-fail separation |
| `src/lib/__tests__/pool-hygiene.test.ts` | `normalizeConfusableSymbol` (Armenian/Cyrillic/Greek/Cherokee homoglyphs), `detectTokenImpersonation`, and `classifyPoolHygiene` (spoofed `$477B` TVL, wash trades, self-pairs, clean majors & RWAs) |
| `src/lib/__tests__/commands.test.ts` | Wilder RSI-14, `/` slash-command parsing (`/compare`, `/ai-meme`, `/whale`, `/save`, `/load`, `/reset`), LP/IL bespoke hijack guards, pair-token normalization, and workspace persistence |
| `src/lib/__tests__/agent-genui-intent.test.ts` | VI/EN intent classification, short Pre-Trade Verdict (`-$400` at `-20%` SL), exact closed-form V3 CLMM LP vs HODL fallback (`IL <= 0`, realistic APR), bilingual wallet prompts, and `update_genui` guards |
| `src/lib/__tests__/rate-limit.test.ts` | Sliding-window IP rate limiter, window expiry reset, IP bucket isolation, bounded pruning, and prompt-length input guard |
| `src/lib/__tests__/a2ui-bridge.test.ts` | Google A2UI v1.0 `createSurface`/`updateDataModel`/`updateComponents` serialization, UAX #31 ID sanitization, `genui-app`/`execution-flow`/`pool-root` bindings, and Dagre layout |
| `src/lib/__tests__/chart-indicators.test.ts` | Pure TradingView chart technical indicators (`SMA`, `EMA`, `Bollinger Bands`, `VWAP`, and Wilder `RSI-14` sub-pane math) |
| **Total: 14 Suites (`122/122` Tests)** | **100% deterministic · 0 live network or LLM calls** |

---

## Attribution

- Powered by **[CoinGecko API](https://www.coingecko.com/en/api/)** (CoinGecko Analyst Pro & Onchain DEX API) and **[GeckoTerminal](https://www.geckoterminal.com/)** for live Solana pool discovery, OHLCV candlesticks, top holders, trades, token metadata, and ecosystem market data.
- Powered by **[Jupiter Swap API v1](https://station.jup.ag/)** and **Solana Mainnet JSON-RPC** (`simulateTransaction`, `getAccountInfo`, `getTokenAccountsByOwner`, `getTokenLargestAccounts`) with live program verification across **Orca Whirlpool**, **Raydium CLMM**, **Meteora DLMM**, **Kamino Lend**, and **Jito Stake Pool**.
