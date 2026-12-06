# DaNeon `[10 Ne]`

**Solana Checklist-Verified Pre-Trade Risk Guard, Mainnet-Simulated Pro DEX Execution & Math-Verified Generative UI Terminal**

> Built for **Long Tail: a CoinGecko API Hackathon on Solana** — *Track: Trading & Financial Markets*

---

## Why DaNeon Is Different

Most DeFi dashboards force traders to jump between noisy charts, unverified DEX pools, and chatbots that hallucinate LP math without touching real on-chain data. **DaNeon `[10 Ne]`** combines CoinGecko Analyst Pro market depth, Solana Mainnet RPC verification, Jupiter execution, and deterministic Generative UI inside one bilingual (`VI | EN`) trading terminal:

1. **6-Check Solana Checklist Verdict (Zero Arbitrary `/100` Scores):**
   - Replaces opaque numeric scores with a transparent 3-tier on-chain checklist inspired by Jupiter Shield & Phantom:
     - **`🟢 SAFE` (`AN TOÀN`)** — passes `6/6` on-chain checks (canonical `SOL/USDC`, `JUP/USDC`, etc.).
     - **`🟡 CAUTION` (`CẨN TRỌNG`)** — `0` critical fails with explicit custody notices (`X lưu ý cần biết`), cleanly distinguishing **bridged tokens** (`ZEC`, `cbBTC`) and **regulated Token-2022 RWAs** (`NVDAx`, `PAXG` with compliance `Mint`/`Freeze`/`PermanentDelegate`) from rug pulls.
     - **`🔴 HIGH RISK` (`NGUY HIỂM`)** — `>= 1` hard fail (unverified rug Mint/Freeze, Token-2022 `TransferHook`/`Paused`/`DefaultAccountState=frozen`, homograph impersonators like `ՍЅᎠТ`/`ÚSDT`, spoofed TVL, zero route, or extreme slippage), guarded by a 2-click pre-swap confirmation in both Demo and Live Wallet modes plus a server-side impersonation guard on `/api/jupiter-swap`.
2. **Pro DEX Swap, `$1,000` Demo Mode & Dedicated `Portfolio` (`Danh mục`) Tab:**
   - **Exchange-Grade Swap Controls:** Clear positive-only decimal inputs (`Mua`/`Bán` with `Token ⇄ USD` toggle and native `USDC | SOL` counter-asset selector on `/SOL` pools), auto-refreshing 15s quote countdown, customizable **Slippage** (`0.1% / 0.5% / 1% / 3%` + custom `%`), **Priority Fee** (`Auto / Fast / Turbo`), **Jito MEV Shield**, and clickable multi-hop Jupiter route breakdowns.
   - **Mainnet-Verified Execution:** Every Demo (`$1,000 USDC`) and Live Wallet (`Phantom`, `Solflare`, `Backpack` via `VersionedTransaction.deserialize`) trade quotes live Jupiter routes, runs full-size **`POST /api/jupiter-simulate`** on Solana Mainnet (zero `$50` downscaling), polls **`GET /api/solana-confirm`** for on-chain finality, and logs **Mainnet Slot**, **Compute Units**, and **TX Signature** in Order History.
   - **Dedicated `Danh mục` (`Portfolio`) Tab:** Auto-collapses the bottom trade tape for full breathing room, displaying 4 live-ticking KPI cards, a Recharts **Donut & Asset-Class Allocation** view (`Stablecoin` · `Crypto` · `RWA`), live-ticking **Positions**, **Demo & Live Order History** with `Sim Slot` / Solscan proof + **CSV export**, and automatic topbar sync between **Demo `$1K`** and **Live / Watch-Only Mainnet Wallets** (with direct `.sol` SNS domain resolution like `toly.sol`).
3. **3 Flagship Math-Verified AI Capabilities + 7-Protocol Execution Flow:**
   - **3-Strategy Loss-Budget Desk (`Bàn 3 Chiến Lược`):** Scans live Solana & RWA pools via CoinGecko Pro, filters risky/spoofed pools, and dynamically balances **Crypto CLMM LP + Gold RWA (`PAXG`) + `USDC` Defense Shield** across 3 tiers (`An toàn` / `Cân bằng` / `Tối ưu phí`) so `-30%` crash drawdown stays inside the user's **Max Loss Budget ($)**.
   - **Real 90-Day CoinGecko Pro OHLCV Backtest (`Backtest 90d`):** Replays **90 real daily CoinGecko Pro candles** on closed-form Uniswap V3 / Orca CLMM math (`IL ≤ 0` enforced via Jensen's Inequality), showing real historical **Time in Range**, **Max Drawdown vs Spot**, and **LP vs HODL** curves right inside the browser.
   - **Wallet Surgery & 1-Click Rebalance (`Phẫu thuật Ví`):** Audits live Demo or Mainnet SPL + Token-2022 holdings, flags Token-2022 extensions (`PermanentDelegate`, `Mint`, `Freeze`), quotes live Jupiter exit slippage, runs a `-30%` crash stress test, and pushes an exact **`Swap $X PAXG`** rebalance order straight into Jupiter Swap.
   - **Zero-Hallucination Harness:** Every Micro-App formula runs through a **Zero-`eval` Recursive-Descent AST Engine** + **5-Stage Automated Math Verifier (`✓ Math Verified`)**, paired with **7-Protocol Mainnet Simulation** (`Solana RPC`, `Jupiter`, `Orca`, `Raydium`, `Meteora`, `Kamino`, `Jito`) and **Google A2UI v1.0** serialization.
4. **Pro Charting & Market Intelligence:**
   - Interactive TradingView `lightweight-charts` with **historical candlestick scrollback** (`GET /api/terminal/candles?before=...`), multi-timeframe (`1s` → `1D`), Decibel-style persistent drawing tools, **SMA / EMA / Bollinger / VWAP / Wilder RSI-14**, bottom 3-tab explorer (`Transactions` with 2px depth bars · `Top Holders` · `Pools`), Arc/Raycast **`Tab mới` (`+`)**, and an idle-aware 1s price tick hub (auto-pauses after 5 minutes idle).

---

## Live Production Screenshots

### 1. Main `SOL/USDC` Pro Terminal & Jupiter DEX Swap
*Clean 3-zone header (`⌘K` coin picker, Quick-Ask bar, `VI | EN`, `Demo $1,000`), live `SOL/USDC` candlesticks with historical scrollback, Pro DEX Swap (`Slippage`, `Priority Fee`, `Jito MEV`, clickable multi-hop route), bottom live trade tape, and persistent `Powered by CoinGecko API · GeckoTerminal` footer.*

![DaNeon SOL/USDC Terminal and Pro Jupiter Swap](public/screenshots/01-terminal-sol-swap.png)

### 2. 6-Check On-Chain Checklist Verdict on Token-2022 RWA (`NVDAx/USDC`)
*Zero `/100` scores — transparent `🟡 CẨN TRỌNG · 4 lưu ý cần biết` checklist clearly explaining regulated RWA `Mint`, `Freeze`, Token-2022 `PermanentDelegate`, and vault/exchange Top-10 concentration alongside live `-20%` stress loss and real Jupiter slippage (`0.01%`).*

![6-Check Solana Checklist Verdict on NVDAx RWA](public/screenshots/02-checklist-verdict-rwa.png)

### 3. Dedicated `Danh mục` (`Portfolio`) Tab — Live PnL & Multi-Asset Allocation
*Auto-collapsed bottom dock with 4 live-ticking KPI cards, Recharts Donut & stacked asset-class allocation (`Stablecoin` · `Crypto` · `RWA`), real-time `SOL` + `NVDAx` + `USDC` PnL, Mainnet-simulated `Sim Slot` order history, and 1-click AI Wallet Surgery launcher.*

![DaNeon Portfolio Tab with Live PnL and Donut Allocation](public/screenshots/03-portfolio-dashboard.png)

### 4. Math-Verified Generative UI: 90-Day CoinGecko Pro OHLCV Backtest & Docked `DaNeon AI`
*Side-by-side `Backtest 90d · SOL` (next to `Bàn 3 Chiến Lược`), live Jupiter Swap, and docked `DaNeon AI` drawer — replaying 90 real CoinGecko Pro daily candles (`54.4%` in range, Max Drawdown `-31.6%` vs `-53.8%` Spot, `+$1,320.63` vs HODL) verified by the 5-stage AST Math Verifier (`✓ Kiểm chứng toán 5/5`).*

![Math-Verified 90-Day CoinGecko OHLCV Backtest and Docked DaNeon AI](public/screenshots/04-genui-backtest-and-ai.png)

---

## System Architecture

```mermaid
flowchart LR
  User["Solana Trader / Quant"] --> Shell["Dockview Terminal + Portfolio Tab + Docked DaNeon AI"]
  Shell --> State["Zustand + React Query + 5m Idle-Paused 1s Tick Hub"]
  Shell --> Paper["$1,000 Mainnet-Verified Demo Wallet (paper-wallet.ts)"]
  Shell --> API["Next.js 16 Route Handlers (/api/* + /api/health)"]

  API --> CG["CoinGecko Analyst Pro API (Pools, 90d OHLCV, Top Holders, Markets, Hygiene)"]
  API --> RPC["Solana Mainnet RPC (Token-2022, Wallet RPC, simulateTransaction)"]
  API --> JUP["Jupiter Swap v1 API (Multi-Hop Quotes, VersionedTransaction, Dry-Run)"]
  API --> Proto["7-Protocol Simulator (RPC, Jupiter, Orca, Raydium, Meteora, Kamino, Jito)"]
  API --> Harness["Agentic Quant & GenUI Harness (MAX_LLM_CALLS_PER_TURN = 3)"]

  Harness --> Tools["Live Discovery, 90d Backtest, Wallet Surgery & Quant Calculator"]
  Tools --> CG
  Tools --> RPC
  Tools --> JUP
  Harness --> Verifier["5-Stage Zero-eval AST + Jensen IL Verifier (math-verifier.ts)"]
  Verifier --> GenUI["Interactive GenUI Micro-Apps + Linked Execution Flows + A2UI v1.0"]
  GenUI --> Shell
```

---

## CoinGecko API & Solana Mainnet Routes

All CoinGecko and RPC calls execute **server-side** through Next.js 16 Route Handlers (`COINGECKO_API_KEY` never reaches the browser), with TTL caching, homograph/wash-trade/spoofed-TVL hygiene filtering, and automatic fallback to public GeckoTerminal when no Pro key is configured.

| Route | Data & On-Chain Purpose |
| :--- | :--- |
| `GET /api/health` | Zero-upstream healthcheck returning `{ ok: true, timestamp }` for Docker, Render keep-alive, and Cloud Run probes |
| `GET /api/pools` | CoinGecko Pro `/onchain/pools/megafilter`, trending & search + `classifyPoolHygiene` (filters homographs, spoofed TVL & wash trades) |
| `GET /api/terminal/candles` | Multi-timeframe OHLCV (`1m`–`1d`) with `before` cursor pagination for infinite historical chart scrollback |
| `GET /api/terminal/pool-full` | Live DEX pool telemetry (TVL, FDV, multi-window volume/txns) merged with CoinGecko Coin Overview |
| `GET /api/terminal/trades-holders` | CoinGecko Pro `/tokens/{mint}/top_holders` (RPC fallback), live DEX trades tape, and cross-DEX pools |
| `GET /api/terminal/markets` | Solana Ecosystem, RWA & Meme market screener with 7-day sparklines |
| `GET /api/terminal/compare` & `cross-intel` | Multi-token Wilder RSI-14 comparison (`/compare`, `/ai-meme`) and whale accumulation / spike radar (`/whale`) |
| `GET /api/terminal/tick` | Coalesced 1s Jupiter slot ticks with 15s CoinGecko fallback cache |
| `GET /api/solana-intel` | Mainnet `getAccountInfo` (`SPL` vs `Token-2022` extensions), `getTokenLargestAccounts` & CoinGecko safety telemetry feeding the 6-check `evaluatePreTradeVerdict` |
| `GET /api/solana-wallet` | Live SPL + Token-2022 balance fetch (`getTokenAccountsByOwner`), `.sol` SNS domain resolution (`toly.sol`), and batch CoinGecko USD valuation for Connected & Watch-Only wallets |
| `GET /api/jupiter-quote` & `POST /api/jupiter-swap` | Live multi-hop Jupiter quotes with custom `slippageBps`, Priority Fee, Jito tip, server-side impersonation guard, and unsigned `VersionedTransaction` builder |
| `POST /api/jupiter-simulate`, `POST /api/protocol-simulate` & `GET /api/solana-confirm` | Full-size Solana Mainnet `simulateTransaction` (Slot, CU, CPI logs), on-chain protocol account verification across 7 protocols, and `getSignatureStatuses` finality polling |
| `POST /api/whiteboard-plan` & `POST /api/quant` | Agentic GenUI planner (3-Strategy Desk, 90d Backtest, Wallet Surgery, Execution Flow) + deterministic Quant & 5-Stage AST Math Verifier (`24 req/min` rate limit) |

---

## Local Quick Start (3 Commands)

**Prerequisites:** Node.js `20+` (or `22+`) and `pnpm 10+` (`pnpm@10.32.1`).

```bash
pnpm install
cp .env.example .env.local
pnpm dev
```

Open [http://localhost:3000](http://localhost:3000) (or run a production build locally via `pnpm run build && pnpm run start`).

### Environment Variables (`.env.example`)
All keys are optional for a quick local run (DaNeon falls back cleanly to public GeckoTerminal Onchain API, public Solana Mainnet RPC, and its built-in `$0` deterministic quant/GenUI engine). Never commit `.env.local` or real API keys.

```bash
# CoinGecko Analyst Pro (recommended for /pools/megafilter, /top_holders & 90d Pro OHLCV)
COINGECKO_API_KEY=
COINGECKO_API_TIER=

# Optional dedicated Solana Mainnet RPC (Helius / QuickNode / Alchemy)
SOLANA_RPC_URL=

# Optional OpenAI-compatible LLM (DeepSeek / OpenRouter / Gemini / Groq) — $0 local fallback built-in
LLM_BASE_URL=
LLM_API_KEY=
LLM_MODEL=
LLM_THINKING=
```

---

## Deploy Outside Vercel (Docker · Render · Google Cloud Run)

DaNeon includes a slim multi-stage `Dockerfile` (`NEXT_OUTPUT_STANDALONE=1`, non-root `nextjs` user, built-in `HEALTHCHECK`) and a fast zero-upstream `GET /api/health` endpoint ready for any container host.

### 1. Docker (Local / VPS / Fly.io / Railway)
```bash
docker build -t daneon:latest .
docker run --rm -p 3000:3000 --env-file .env.local daneon:latest
```
Verify readiness: `curl http://localhost:3000/api/health` → `{"ok":true,"timestamp":"..."}`.

### 2. Render (Docker Web Service)
1. Create a **New Web Service** connected to this repo and select **Environment: Docker** (uses the root `Dockerfile` automatically).
2. Set **Health Check Path** to **`/api/health`** (fast zero-RPC response — also ideal for external uptime pings to keep free/starter instances warm).
3. Add your runtime env vars (`COINGECKO_API_KEY`, `COINGECKO_API_TIER=auto`, optional `SOLANA_RPC_URL`, `LLM_*`) in Render's **Environment** tab and deploy.

### 3. Google Cloud Run
```bash
gcloud run deploy daneon \
  --source . \
  --region asia-southeast1 \
  --port 3000 \
  --allow-unauthenticated \
  --set-env-vars "COINGECKO_API_TIER=auto"
```
Configure `COINGECKO_API_KEY`, `SOLANA_RPC_URL`, and optional `LLM_*` via Cloud Run Secrets / Environment Variables, and point the startup/liveness HTTP probe to `/api/health`.

---

## Verification & Test Suite

```bash
pnpm exec tsc --noEmit # Strict TypeScript type-check (0 errors)
pnpm run lint          # ESLint across the full codebase (0 errors, 0 warnings)
pnpm test              # Vitest unit suite: 20 suites, 178/178 deterministic tests
pnpm run build         # Production Next.js 16 build (set NEXT_OUTPUT_STANDALONE=1 for Docker)
```

Test coverage spans **20 deterministic suites (`178/178` tests, zero live network calls)**:
- **Risk & Pool Hygiene:** `pretrade-verdict.test.ts` (6-check 3-tier verdict for SPL, Bridged, Token-2022 RWA/hooks/pausable & multi-token isolation), `pool-hygiene.test.ts` (Unicode/NFD/Lisu homographs, spoofed TVL, wash trades).
- **Execution, Swap & Portfolio:** `swap-utils.test.ts`, `paper-wallet.test.ts`, `portfolio-analytics.test.ts`, `jupiter-simulate.test.ts` (full-size dry-run, swap guard, finality confirm, `.sol` SNS), `protocol-simulate.test.ts`, `execution-flow.test.ts`, `solana-wallet-surgery.test.ts`.
- **Quant, Backtest & Math-Verified GenUI:** `quant.test.ts` (CLMM `IL <= 0`, unified PAXG shockwave, timestamp-aligned basket backtest), `flagship-genui.test.ts` (3-Strategy Loss-Budget Desk, 90d OHLCV Backtest, Wallet Surgery), `harness-math-verifier.test.ts`, `genui-engine.test.ts`, `quant-pro.test.ts`, `agent-genui-intent.test.ts`, `a2ui-bridge.test.ts`.
- **Charting, Commands & Hardening:** `chart-indicators.test.ts`, `commands.test.ts`, `rate-limit.test.ts`, `ux-audit-invariants.test.ts`.

---

## Attribution

- Powered by **[CoinGecko API](https://www.coingecko.com/en/api/)** (CoinGecko Analyst Pro & Onchain DEX API) and **[GeckoTerminal](https://www.geckoterminal.com/)** for live Solana pool discovery, OHLCV candlesticks, top holders, trades, token metadata, and ecosystem markets.
- Powered by **[Jupiter Swap API v1](https://station.jup.ag/)** and **Solana Mainnet JSON-RPC** (`simulateTransaction`, `getAccountInfo`, `getTokenAccountsByOwner`, `getTokenLargestAccounts`) with live program verification across **Orca Whirlpool**, **Raydium CLMM**, **Meteora DLMM**, **Kamino Lend**, and **Jito Stake Pool**.
