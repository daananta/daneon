# DaNeon

**Why flag a 50 USDC swap that costs just 0.59% to reverse?**

For a Solana trader sizing a position, the sell route can matter more than the chart. DaNeon gets both quotes from Jupiter and checks the pools on that route against the CoinGecko API.

In a recorded Punch/SOL comparison, **one of three sizes** met a 0.60% cost limit. Add a 0.05% cap on each sell pool's TVL and **none fit**. The 50 USDC order alone represented 0.0859% of the Meteora pool. The quotes stayed the same.

[Live app](https://daneon.tech) · [Live exit replay](https://daneon.tech/?replay=exit) · [Run locally](#run-locally) · [Demo walkthrough](docs/demo.md) · [Verify the numbers](src/lib/__tests__/exit-replay.test.ts) · [Powered by CoinGecko API](https://www.coingecko.com/en/api)

## Try it in 30 seconds

1. Stay in **Demo** and click **See why**, open [the live exit replay](https://daneon.tech/?replay=exit), or open [localhost](http://localhost:3000/?replay=exit) after local setup. **Exit replay** in the footer brings it back.
2. The dialog opens with **+ TVL cap** active and shows **0/3 · 50 USDC fits on cost but exceeds the TVL cap**. Switch to **Cost only** and back to **+ TVL cap** to see how the cap changes the verdict for 50 USDC. Open **Show the math and sources** to see the exact sell-back amount, pool TVL and Solana slot.
3. Select **Quote refresh** for a separate recording. Change the cost limit from **0.60%** to **0.75%**. The cost verdict changes while the volume alert remains.

![DaNeon compares three Punch order sizes using Jupiter quotes and CoinGecko TVL. The 50 USDC size passes the cost test but exceeds the sell pool cap.](public/screenshots/20-exit-replay.png)

Both examples use dated observations from December 2026. The replay cannot set the order amount, change live limits, sign a transaction or supply a missing live quote. The terminal keeps fetching its own data. [See the mobile replay](public/screenshots/22-replay-mobile.png).

### Check today's market

Choose **View current order** to return to your own ticket. Pick a pool in **Assistant → Trending pools** (in a new Assistant chat) or search by pool address. Open **Order** on a phone. Try **200 USDC → Exit intelligence**, set **Cost limit** to **0.60%** and enter **0.05** in **Max share per sell pool (%)**. Expand a row to see its actual venues and the limits on the evidence. The example caps are yours to adjust. **Use size** fills the ticket and checks the new quote without placing an order.

![Live session captured on December 13. The PumpSwap chart is open but CoinGecko shows a volume alert on the Jupiter exit route.](public/screenshots/21-route-alert.png)

### Inspect the risk behind a quote

- **Exit intelligence** requests a buy quote and a resale quote of the entire expected output at each tested size. The comparison uses exact token amounts. For USDC orders, try **Max share per sell pool** with **0.10%**. The cap follows Jupiter's resale route. Each split allocates the original USDC notional by input token units, merging branches and summing repeated pools. The largest share across sell pools is compared with the cap. Any missing pool, stale TVL or unreconciled token flow prevents that size from passing an enabled cap. The largest size shown satisfies the selected arithmetic limits. It can still carry route, holder, transfer or liquidity warnings. TVL is a pool snapshot and does not measure executable depth.
- **Find my breaking point** opens in **Simulate**. In Assistant, try “Stake 10 SOL via Jito, borrow USDC on Kamino at 25% LTV, Orca LP ±10% for 60 days.” Test a different loss limit. **Use live parameters** previews the active Kamino floating reserve’s liquidation threshold and borrowing APY in this panel only. Holding the observed APY constant, the preview converts it to the simple rate that gives the same debt at the model horizon. The original plan stays unchanged. The scanner keeps the current allocation and varies the price shock. The table compares each level with daily highs or lows from the matching pool. A count of days at or beyond a price says nothing about how often a real position would have been liquidated.
- **Show your math** opens from a KPI marked **ƒx**. Follow the expression, unrounded result, edited inputs and calculation steps. The price anchor can stay locked while a newer pool price is available. The order comparison also shows both quote slots, slippage and raw amounts. Orca fixed fees are checked against Whirlpool accounts by owner and both mints. An adaptive base rate alone cannot establish the current trading fee. Automatic LP assumptions follow the selected venue and both mints. Switching venue preserves a manually edited APR. If the strategy uses a zero-income assumption when fees are missing, it labels the assumption. Estimated annual gross fees use 24h volume × fee fraction ÷ TVL × 365, before protocol fees and range effects. Older saved plans may lack timestamps or fee sources.

The [walkthrough](docs/demo.md) separates the December 13 pool comparison from the December 12 price change below.

### What changed in 22 seconds

On December 12, 2026 at 11:51:33 UTC, all three quotes met the limit. The 50 USDC buy used two Meteora pools. Its exit crossed [Punch/SOL on PumpSwap](https://www.geckoterminal.com/solana/pools/A6KHMiFzn9AM7VKBtVP4fZNY9bCo2jP63R9dphaW1vrq), where hourly volume was **54.75% below** the hourly average of the previous five hours. CoinGecko also flagged **3 of 300 swaps**. One BisonFi hop remained unverified.

| Spend (USDC) | Buy quote (Punch) | Sell back (USDC) | Change (USDC) | Cost | Fits 0.60%? |
| ---: | ---: | ---: | ---: | ---: | :--- |
| 50 | 18,862.954127 | 49.893060 | −0.106940 | 0.213880% | Yes |
| 100 | 37,690.889980 | 99.665415 | −0.334585 | 0.334585% | Yes |
| 200 | 75,226.830981 | 198.808752 | −1.191248 | 0.595624% | Yes |
| 50, refreshed | 18,682.060134 | 49.669849 | −0.330151 | 0.660302% | No |

At **11:51:55 UTC**, the new 50 USDC quote exceeded the limit. The trader stopped. No transaction was sent. These are two observations, with no claim that the alerts predicted the change. Costs exclude network fees and execution slippage.

[December 12 pool evidence including the volume comparison, flagged trades and LP flows](public/screenshots/15-punch-evidence.png)

<details>
<summary>Verify the two replays, route matches and alerts offline</summary>

Run `node scripts/verify-replays.mjs` with Node.js alone. It checks the SHA-256 digests, mint directions, timestamps, route continuity, amounts and thresholds in the [replay manifest](docs/replay-manifest.json). It reads three local extracts and compares 10 quote pairs in integer units. Matching digests establish reproducibility against this copy. They cannot authenticate the providers or establish a fill.

After installing dependencies, run

```sh
pnpm exec vitest run src/lib/__tests__/{exit-replay,recorded-quotes,market-risk,market-risk-api}.test.ts
```

The [December 13 extract](src/lib/replay/punch-pool-limit.json) preserves six quote legs and the matched Meteora observation. The [December 12 extract](src/lib/replay/punch-market.json) preserves eight legs and normalized market observations. The [page](src/app/page.tsx) derives read-only summaries on the server. [Tests](src/lib/__tests__/recorded-quotes.test.ts) also cover an [earlier session](src/lib/__tests__/fixtures/punch-order-sizes.json) where only one size met the same cost limit.

[Comparison](src/lib/round-trip-quotes.ts) uses a quarter, half and all of the ticket amount, rounded down to whole token units at the mint's precision. Each reverse leg spends the full expected buy output. The terminal skips duplicates, zero and sizes below the applicable minimum. The [signed change](src/lib/swap-intent.ts) is `(sell quote / spend − 1) × 100`. The table reports loss as a positive cost. The [limit check](src/lib/order-size-comparison.ts) compares integer units before rounding. Slippage applies separately to each [Jupiter quote](https://developers.jup.ag/docs/swap/v1/get-quote).

A comparison expires 30 seconds after its earliest observation or request start, whichever comes first. The ticket and the reverse-quote check have a separate 20-second window. A cache hit retains the original observation time. An unverified quote leaves that row unscored. An unknown venue reduces coverage. **Buy vs CoinGecko pool** compares the Jupiter buy price with the selected pool's USD price, assuming 1 USDC = 1 USD. [Inspect the rules, gaps and timestamps](docs/demo.md#evidence-rules).

</details>

## Run locally

Use Node.js 22 or newer and pnpm 10.32.1. From the repository root, create a local environment file if you do not already have one.

```sh
pnpm install --frozen-lockfile
test -f .env.local || cp .env.example .env.local
pnpm dev
```

Open [localhost on port 3000](http://localhost:3000). Append `?replay=exit` to the app URL for the Demo walkthrough. The replay uses no API credits of its own. For the production build, use `pnpm build` followed by `pnpm start`. The default production build uses Webpack. `pnpm build:turbo` runs the alternate Turbopack build. A desktop viewport gives the full workspace. On phones, switch between **Order** and **Chart**.

Use `/save My Desk` to save the current tabs and layout in this browser and `/load My Desk` to reopen them. The [workbench store](src/store/workbenchStore.ts) keeps up to 20 named workspaces, newest first. Saving the same name again replaces that entry, ignoring case. Older saves without layout data reopen with the default layout. The [workspace](src/components/workbench/DockviewWorkspace.tsx) restores the layout after the tabs load and saves the applied layout immediately on `/load`. Browser storage limits can evict older saves.

### Server configuration

Keep secrets out of browser variables and source control. [The environment template](.env.example) contains no credentials. No seed phrase or private key is required.

| Environment | Behavior |
| --- | --- |
| `COINGECKO_API_KEY`, `COINGECKO_API_TIER` | `auto` (default) treats **any** key as Pro, including Demo keys. Like `pro`, it uses `/api/v3/onchain` with `x-cg-pro-api-key`. Select `demo` explicitly for a Demo key. `public` or no key uses public endpoints. |
| `COINGECKO_WS_DAILY_CREDITS` | Pool candle streaming credits per process per UTC day. Blank or unset uses the default `COINGECKO_WS_DAILY_CREDITS=3000`. Use 1–7 digits. Zero, commas and other invalid values disable streaming. |
| `LIVE_CANDLES_MAX_STREAMS_PER_IP` | Distinct pool and timeframe subscriptions per client IP. Defaults to `2` for blank, zero or invalid values. The global limit of four streams still applies. |
| `JUPITER_API_KEY` | Optional server key for Jupiter. Public requests can be throttled, particularly when resizing orders. |
| `SOLANA_RPC_URL` | Mainnet RPC for mint checks, portfolios, simulation and transaction status. Public RPC fallbacks have limited capacity. |
| `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`, `LLM_THINKING` | Optional OpenAI-compatible translator. Defaults to `https://api.deepseek.com/v1` and `deepseek-flash` (non-thinking mode on `deepseek.com`; set `LLM_MODEL=deepseek-flash` explicitly in production deploy env if desired). Production requires HTTPS except for HTTP on `localhost`, `127.0.0.1` or `[::1]`. |
| `DEEPSEEK_API_KEY` | Legacy fallback sent to the configured `LLM_BASE_URL` when `LLM_API_KEY` is blank. Leave both keys blank to disable model calls. |
| `LLM_DAILY_MAX_CALLS` | Maximum outbound attempts per process per UTC day. Defaults to `2000` for an unset, blank or invalid value. Set `0` to disable the cap. Failed attempts and retries count. After the cap, the planner can still use supported local plans. |
| `LLM_CACHE_HIT_USD_PER_M`, `LLM_INPUT_USD_PER_M`, `LLM_OUTPUT_USD_PER_M` | Optional USD rates per million cached input, uncached input and output tokens. The chat displays an estimate only when usage and all three rates are available. |
| `TRUST_PROXY_PLATFORM` | Trust is automatic on `VERCEL=1` or a nonempty `FLY_APP_NAME`, `K_SERVICE`, `RENDER` or `RAILWAY_ENVIRONMENT`. Opt out with `none`, `false` or `off`. On a VPS behind Nginx, Caddy or Traefik, set `proxy` after securing the [origin](#single-node-deployment-only). |
| `NODE_OPTIONS` | Optional runtime setting. For example, `NODE_OPTIONS=--max-old-space-size=1536` limits V8 old space to 1536 MiB. Allow additional container memory for other allocations. The image sets no heap override. |
| `NEXT_OUTPUT_STANDALONE` | Build setting. Docker sets `NEXT_OUTPUT_STANDALONE=1` to generate `.next/standalone/server.js`. Leave unset for local builds served by `pnpm start`. |
| `ENABLE_HSTS` | Build setting, off by default. Prefer HSTS at the HTTPS proxy. Only `ENABLE_HSTS=true` enables the app header for two years with `includeSubDomains` and `preload`. Ensure every subdomain supports HTTPS first. |

In `demo` mode, wallet reads send `x-cg-demo-api-key` only for batch USD pricing (`/simple/token_price/solana`). Other CoinGecko market and coin detail requests under `/coins/*` can also use this key. Onchain reads stay on unauthenticated public GeckoTerminal. The server does not detect Demo keys automatically.

Recognized strategy requests run locally. [Translation](src/lib/strategy-ir/llm-translator.ts) sends the current request, locale, parsed constraints and an optional ticker. It allows two attempts with an 18-second timeout each and rejects response content longer than 16,000 characters. A base URL containing `deepseek.com` forces `thinking: { type: "disabled" }` regardless of `LLM_THINKING`. Set `LLM_THINKING=disabled` to send that field to another compatible provider. Pinned labels can be renamed locally by specifying the new text. An ambiguous request to shorten a label leaves it unchanged.

## How CoinGecko API is used

[Server-side market data](src/lib/coingecko.ts) connects the selected Solana pool and mint to the rest of the workflow. These paths are relative to the onchain API base.

| Question | Data | Where to inspect |
| --- | --- | --- |
| Which pools are active? | `/pools/megafilter`, `/networks/solana/pools`, `/networks/solana/trending_pools` and `/search/pools` | [Pool discovery](src/app/api/pools/route.ts) and search by symbol, pool or mint |
| What changed in the open candle? | [OnchainOHLCV (G3)](https://docs.coingecko.com/websocket/onchainohlcv) for the selected Solana pool, base token in USD, with [REST history](https://docs.coingecko.com/reference/pool-ohlcv-contract-address) | [Shared feed](src/lib/live-candles/hub.ts) and [candle reconciliation](src/lib/live-candles/series.ts) |
| Which pools would this order touch? | [Multiple pools](https://docs.coingecko.com/reference/pools-addresses), checked against each Jupiter AMM key and both mints | [Buy and sell routes](src/lib/market-risk/route-exposure.ts) |
| Did trading slow or did liquidity leave? | Pool volume, transaction counts, [flagged trades](https://docs.coingecko.com/reference/pool-trades-contract-address) and [LP events](https://docs.coingecko.com/reference/pool-liquidity-events-contract-address) | [Evidence API](src/app/api/terminal/market-risk/route.ts) and [alert rules](src/lib/market-risk/evaluate.ts) |
| Who holds the supply? What did a bad hour cost? | [Mint distribution](https://docs.coingecko.com/reference/token-info-contract-address), holder counts, largest holder and [closed USD candles](https://docs.coingecko.com/reference/pool-ohlcv-contract-address) | [Price stress and holders](src/lib/market-risk/historical-stress.ts) |
| What happened to LP versus holding? | Pool OHLCV over up to 90 days. A full window spans 91 daily closes. Young pools may have shorter histories or four-hour bars. | [Pool and candle validation](src/lib/genui/pool-replay.ts) and [LP accounting](src/lib/genui/historical-backtest.ts) |
| What is the wallet exposed to? | RPC balances with USD pricing for up to 30 mints including SOL and metadata for up to 12 unknown tokens | [Portfolio](src/lib/solana-wallet-rpc.ts) and [wallet audit](src/lib/solana-wallet-surgery.ts) |

The [evidence panel](src/components/terminal/right-panel/MarketEvidence.tsx) separates the token, selected pool and routed pools. The public path can lack flags, LP events and holder data. Missing observations stay unknown. The full recording used CoinGecko Pro. The comparison’s cost and TVL limits are advisory. [Live buy checks](#how-solana-is-used) can block signing even when a size meets both limits.

Select **1m** to watch a one-minute candle form. **Live** means a recent pool update arrived. The chart renders up to once a second when CoinGecko sends data. **Idle** means the connection is open and awaiting a new observation. **60s** means the chart checks REST once a minute. A quiet pool can have gaps. The chart replaces cumulative volume on each update and reconciles closed candles against history. The Jupiter price in the header never rewrites a pool candle.

Live candle SSE is Pro-only. When present, the browser’s `Sec-Fetch-Site` header must be `same-origin`. Visible charts share a [subscription](src/app/api/terminal/candles/live/route.ts) per pool and interval. The [hub](src/lib/live-candles/hub.ts) allows four distinct streams (`MAX_STREAMS=4`), 96 viewers in total (`MAX_VIEWERS=96`) and eight viewers per IP (`MAX_PER_IP=8`). Each IP can watch two distinct streams by default (`MAX_STREAMS_PER_IP=2`). Two tabs watching the same pool and interval use one stream slot and two viewer slots. The final tab leaving releases that IP's stream slot even when another IP stays subscribed. Excess viewers use snapshots. Each five-minute lease ends with a jittered reconnect after 250–1499 ms. Pausing, hiding or closing the last chart releases the subscription.

The [credit guard](src/lib/coingecko-budget.ts) checks [account usage](https://docs.coingecko.com/reference/api-usage) before using Pro and rechecks during use every five minutes or after about 250 credits. It reserves 30% of the total monthly allocation plus a buffer of 0.2% (at least 10 credits). With a 500,000-credit plan this stops paid reads around 151,000 remaining. A per-key monthly cap, when present, can further reduce the allowance. A failed usage probe pauses Pro access for 60 seconds before retry, or 15 minutes if the budget is depleted. Public data is used where available. Pro-only observations can become unavailable.

The server counts REST attempts and charges its local budget 0.1 credit per upstream [WebSocket frame](https://docs.coingecko.com/websocket), including control messages. Restarting clears the local daily stream counter and triggers a balance check on first use. Other applications and delayed usage reports can reduce the actual balance between checks.

If a refresh fails, the server can return a labeled snapshot of pool data or candles for up to five minutes from observation. The trade tape has a two-minute limit. Terminal markets, pool details, trades and holders, comparisons, cross-intel, tick fallbacks and protocol pool lookups share the [CoinGecko and GeckoTerminal gateway](src/lib/coingecko.ts). Concurrent reads of the same URL share one upstream request. An HTTP 429 `Retry-After` header pauses that URL across routes while other URLs remain available. [Outage tests](src/lib/__tests__/market-resilience.test.ts) cover throttling, recovery and expiry. These snapshots cannot substitute for a Jupiter quote.

When the pool fee or volume is unavailable, the Quant API needs an explicit scenario APR to run the fee-dependent projection. An explicit zero APR is a scenario input. A published zero tier represents an observation. Strategy assumptions such as no fee income, constant USDC parity or a gold shock factor are separate from quoted results. The public data path can return throttling errors. Cached market snapshots may lag. An unavailable exit quote leaves exit impact unknown and blocks a live buy. Missing history produces an unavailable replay. The scenario model can still run when a trustworthy spot price exists.

### From a quote to a decision

1. [Known mint identities](src/lib/solana-assets.ts) and [pre-trade checks](src/lib/pretrade-risk.ts) use local rules. [Server reads](src/lib/solana-onchain.ts) resolve unknown token precision from mint accounts and reject contradictory decimal hints. The [Metis quote](https://developers.jup.ag/docs/guides/how-to-build-a-custom-swap-with-metis) reports impact as a fraction. The adapter turns `0.01` into `1%` exactly once. Top 10 for WSOL describes wrapped token accounts. It cannot establish concentration of native SOL.
2. The [ticket](src/components/terminal/right-panel/useTicketQuote.ts) scopes the buy or sell to a pool, mints, amount, decimals and slippage. The [reverse quote](src/lib/round-trip-quotes.ts) sells the entire expected output. Both use [the same route checks](src/lib/ticket-quote.ts). A failed or expired quote leaves the result unverified.
3. **Pool matches** counts matching hops across both legs. **Sell hops with TVL** counts positive, observed reserves on the reverse leg. Estimates are listed separately. Each flagged count uses the sample and observation window of that specific pool.
4. [Ticket recheck](src/lib/market-risk/exit-review.ts) compares the current return in atomic units with the cost limit saved at selection. It checks the current sell route without reserve estimates. These limits are advisory. A changed amount, pair, wallet, mode or slippage clears the comparison.

## How Solana is used

| Surface | What happens |
| --- | --- |
| Demo swap | Virtual balances in local storage. The order uses a full-size Jupiter quote and [Solana simulation](https://solana.com/docs/rpc/http/simulatetransaction). A verified public dry-run signer balance limitation can qualify for paper settlement. It does not establish that a wallet can fill the order. |
| Connected wallet | Read balances, inspect positions and check mint authorities, Token-2022 extensions and concentration. A watched address has no signing authority. |
| Live execution | Only **Terminal → single Jupiter ExactIn swap** can request a signature. Supported Jupiter v6 route formats are deliberately limited. The ticket and server both gate signing. The wallet signs and submits. No live-money execution is certified by this repository's tests. |
| Strategy graph | Scenario planning, paper steps and protocol dry runs for supported operations. Pipeline signing, portfolio rebalance and quick-sell signing, relay and live Jito tips are disabled. Conditional TP/SL scenarios have no automated watcher. |

**Live buy gates**

- The [ticket](src/components/terminal/TerminalRightStats.tsx) requires a matching entry quote and a verified exit quote. A `danger` verdict or price impact of 10% or more on either leg blocks signing. Buying a token other than SOL or USDC also requires successful on-chain RPC checks.
- [The swap route](src/app/api/jupiter-swap/route.ts) rejects `riskOverrideConfirmed: true`, `jitoMev: true` and missing, invalid or ≥10% price impact. For outputs other than SOL and USDC, it also rejects missing RPC verification or an unresolved token symbol. It refreshes the quote and aborts on excessive downward drift from the reviewed output, a changed intent or an output below the displayed minimum.

The server forces `asLegacyTransaction=true` for the Jupiter quote and swap, requires static account keys (zero address lookup tables) and simulates the original [blockhash](https://solana.com/docs/rpc/http/simulatetransaction). The [verifier](src/lib/verify-swap-transaction.ts) checks the unsigned message on both server and client. It accepts a limited subset of Jupiter v6 `route` and `shared_accounts_route` instructions. The server checks the Mainnet genesis hash, requires at least 15 blocks before the reported expiry and blocks a swap that would close an existing wrapped SOL account. Complex routes can be unavailable. Simulation cannot guarantee the state, price or fee when the wallet submits.

[Confirmation](src/lib/swap-confirmation.ts) records the signature and a SHA-256 digest of the reviewed message in this browser. A matching pending order blocks another submission. After reconnecting, status reads resume without resubmitting. A [confirmed signature](https://solana.com/docs/rpc/http/getsignaturestatuses) can arrive before a [transaction receipt](https://solana.com/docs/rpc/http/gettransaction). The active wallet retries missing receipts and finality for up to five minutes after confirmation. Check wallet history before retrying if the blockhash expires, the wallet disconnects or no signature returns.

[Receipts](src/lib/swap-receipt.ts) compare the message digest, payer, signature, slot and token deltas. Native SOL also requires matching temporary WSOL transfers and a balance change adjusted for network fees and account rent. Unproven amounts stay labeled **Quote**. Review any mismatch on Solscan.

The [wallet snapshot](src/lib/solana-wallet-rpc.ts) requires SOL, SPL and Token-2022 reads from a single node at or after the requested slot. It returns at most 100 holdings. Pricing covers up to 30 mints including SOL, and metadata lookup covers up to 12 unknown tokens. Missing prices are excluded from the priced subtotal, including missing stablecoin prices. Kamino and CLMM scans run in parallel with a 3.5-second timeout each. The CLMM scan covers up to 24 candidate NFTs. A timeout or excess candidates leave coverage incomplete.

## Would holding the tokens have been better?

Select **Assistant → LP backtest** (in a new Assistant chat) on the same Punch/SOL pool. In a separate 90-day replay, a hypothetical $5,000 concentrated position in a ±15% band ended at **$2,916.26**. Holding the starting tokens ended at **$19,119.49**. The LP finished entirely in SOL and its peak-to-trough loss at daily closes reached **60.6%**.

![Punch/SOL replay with 17 of 91 closes in range, LP drawdown, HODL comparison and final inventory](public/screenshots/11-punch-replay.png)

CoinGecko Pro supplied 91 daily candles opening September 12 through December 11, 2026 UTC. The CLMM model assumes $0 fees earned and excludes trading, network, slippage and rebalancing costs. The modeled LP trailed by **$16,203.24**. The calculation uses unrounded end values, so subtracting displayed amounts differs by one cent.

Ask for one period of **1 to 90 whole days**. Seven days need eight daily closes. On a young pool the replay can use 43 four-hour closes for the same seven days. This fallback covers at most 15 days (90 × 4 hours). Longer requests require daily history. The first close sets the starting inventory and the band. A shorter history leaves the requested return unavailable. Without a stated period, check the measured span shown on the chart. **What-if scenario** uses a separate spot snapshot.

Expand **Price source & assumptions** to check the pool, mints and UTC dates. For Punch/SOL, the replay divides USD per Punch by SOL per Punch at each close. It compares that result with a third series, direct USD per SOL, from the same pool and provider. This adds one OHLCV read to a successful uncached replay. A relative difference above 0.5% (`5e-3`), missing observations or inconsistent sources block the historical result. This check can miss an error shared by both USD series. Rerun older saved replays that lack the required evidence. [Review the replay tests](src/lib/__tests__/lp-replay.test.ts).

## What we built since December 1

Work for [Long Tail · Trading & Financial Markets](https://superteam.fun/earn/listing/long-tail-trading-and-financial-markets-with-coingecko-data/) since December 1, 2026 includes the pool terminal, the [typed strategy compiler](src/lib/strategy-ir/compiler.ts), asset and custody validation, economic guards, interactive stress tests, cashflow graph, order-size comparison, CoinGecko market alerts, route matching, interactive exit replays and historical price stress. The compiler converts a plan to formulas and execution steps. The assistant summary uses evaluated scenarios. Expand **Advanced** to review rates and allocations.

### Try a follow-up in Demo

In **Assistant**, enter “Stake 10 SOL via Jito, borrow USDC on Kamino at 25% LTV, Orca LP ±10% for 60 days.” Keep the simulation selected. Ask “Reduce LTV to 20%”, then “What if SOL falls 40%?” The first request revises the model. The second reports scenario equity, PnL, debt and health factor while keeping your slider settings. Ask “Undo” to restore the prior revision. Simulation snapshots live in the server process for up to six revisions per session and expire after 30 minutes of inactivity.

On a token chart, ask “What is the round trip cost for 200 USDC?” Check the mint, both Jupiter quotes and any CoinGecko pool warnings. The result excludes network fees and depends on the available routes. Missing or stale quotes leave the exit cost unknown. Chat cannot submit orders.

### How to read the thresholds

The [stress scan](src/lib/strategy-ir/breaking-points.ts) starts at 0%, checks both directions from −95% to +100% in one percentage point steps, then refines the first observed crossing 18 times by bisection. It can miss a narrow breach between samples. The loss limit comes from the strategy or starts at 10% of opening capital for this view only. The three-option desk tests its Balanced allocation. The LP fee model drops the entire horizon’s fees at the range edge, so modeled PnL can jump past a loss limit.

[Daily candles](src/lib/market-risk/threshold-history.ts) cover up to 90 closed UTC days. The open day is excluded. Missing dates reduce coverage. Annualized volatility uses the sample standard deviation of consecutive daily log returns times √365, with a minimum of 14 pairs. The [CoinGecko token info](https://docs.coingecko.com/reference/token-info-contract-address) panel sums all three reported holder buckets for Top 40. A GT Score below 45 triggers a DaNeon warning. Missing flags stay unknown.

[RPC holder coverage](src/lib/market-risk/mint-rpc.ts) is independent of mint verification. The default public providers skip [getTokenLargestAccounts](https://solana.com/developers/docs/rpc/http/gettokenlargestaccounts). Set `SOLANA_RPC_URL` to a provider that supports indexed reads for SPL account concentration. Token accounts can include protocol vaults. The Security panel labels the source of the displayed Top 10. The Top Holders tab can use [CoinGecko Pro](https://docs.coingecko.com/reference/top-token-holders-token-address) and labels RPC rows separately. A missing list stays unknown.

The [BisonFi WSOL/USDC estimate](src/lib/market-risk/bison-reserves.ts) covers only `8FnX3xo2yYw3EUE6w3nQA4GfXGS9wpK6oj3veJpbFzLo`. It relies on unpublished vault and mint offsets `120..248` (end exclusive). A layout change can invalidate the estimate. Opening **Exit intelligence** on a matching route can request a reserve estimate using the exact market and both token vaults in one RPC snapshot. DaNeon checks the program, market layout, vault owners and mints. The estimate uses [CoinGecko Pro USD prices by mint](https://docs.coingecko.com/reference/simple-token-price) for both balances, including USDC. The process shares results for up to 30 seconds and caches an unavailable estimate for 5 seconds before retrying. The credit reserve still applies. The comparison excludes estimates by default. To include one, enter a TVL cap and enable **Use BisonFi estimate**. The setting lasts until the comparison closes. Missing, stale or mismatched evidence cannot satisfy the cap. Inventory does not establish executable depth, volume or trade quality.

For supported SOL or jitoSOL collateral against USDC, the [Kamino comparison](src/lib/market-risk/kamino-reference.ts) reads Main Market max LTV and borrow APY. Solana RPC independently checks the reserve owners, market, mints and liquidation threshold. If the threshold differs, a second calculation changes just that threshold and holds modeled APR fixed. Jito backing uses pool lamports divided by token supply before fees. Neither figure is a wallet-specific oracle or execution quote. Opening the panel requests market evidence on demand. Changing the loss limit uses local calculations.

### What the model assumes

[See the 100 SOL scenario with debt, unpaired tokens and a shock matrix](public/screenshots/06-strategy-stress.png).

Staking APY uses compound growth over the horizon. Borrow APR uses simple interest. The 100 SOL example assumes 7% staking APY, 8% borrow APR and a liquidation threshold of 80%. The rates and thresholds are model inputs. Check actual reserves before relying on them. A manual 50/50 split can leave tokens unpaired when the chosen range requires a different mix. The model accounts for those tokens separately.

Select **100 SOL** in a new Assistant chat and set **SOL Price Shock** to −30%. **Execute** is available only when the graph is complete, its market snapshot is fresh and its venue and mints match. If the tab shows **Analysis only**, read the reason and update the market before creating another plan. On a phone, tap **Edit parameters** for sliders and **Graph** for the diagram. Step previews show token debits, credits, locked collateral and debt. Before simulation, a jitoSOL estimate uses the deepest eligible matching pool returned by mint search. If that price is missing, the preview shows an approximate dollar value. Only the simulation can replace that estimate with a simulated quantity.

![Demo cashflow graph with an explicit SOL funding shortfall and per-step balance changes](public/screenshots/02-2d-cashflow-dag.png)

**Deposit 100 Demo SOL** adds virtual capital to the deposit basis. This leaves the original USDC balance untouched and creates no swap history.

[Step metrics](src/lib/execution-step-metrics.ts) resolve LP ranges and collateral units before the [execution panel](src/panels/execution/ExecutionFlowPanel.tsx) renders the plan. A token quantity alone cannot establish USD collateral. Without a matching price or upstream stake value, the quantity stays in token units. [Step labels](src/panels/execution/step-presentation.ts) describe a handoff. The [Demo settlement](src/lib/demo/settle.ts) records what actually changed.

**Reading a Demo run.** Estimated amounts come from the plan. A simulated amount comes from a dry run. **Booked** shows the [wallet and position changes](src/lib/demo/settle.ts) saved for that step. Borrowing adds both USDC and a liability. The Demo lending model tracks principal only and unlocks collateral proportionally on repayment. A modeled LP holds the two deposited assets at the recorded pool. Its value follows their prices, with no fee accrual or rebalancing. Redemption requires the full recorded basket. Older LP entries without token quantities cannot be redeemed this way.

If a step fails, **Resume** skips booked steps and keeps the original sizes. **Reset progress** starts a new run and keeps the wallet balances. The browser saves the wallet and Demo runs together. All Demo writes use the same [Web Lock](src/lib/demo/reconcile.ts) across tabs and check the saved snapshot before publishing the change. If another tab saved first, reload and review the latest balance and runs before retrying. A failed write stops settlement. Demo stays read-only without Web Locks or when its wallet or run history cannot be recovered in full. Use HTTPS or localhost in a browser that supports Web Locks. Back up local state before changing versions.

Before the first combined save, both legacy records must still match. The old history has 40 shared slots. Adding a local record in real mode preserves existing Demo entries. If all 40 are Demo, the new record stays in the tab and the app warns that it could not be saved. After the first combined save, the wallet holds up to 40 Demo runs and the separate local history holds up to 40 real runs. Always check transaction status before retrying after a local storage failure.

The Crypto + RWA preset requires a trusted PAXG pool with at least $150,000 in liquidity. If no pool qualifies, the app stops before generating an allocation. The 100 SOL scenario remains available independently.

Historical replay uses observed price bars with modeled liquidity and fees. An in-range close does not establish how long the price stayed in range. Drawdown measured at closes can miss deeper losses between them. The model cannot reproduce position-specific fee accrual or liquidation ordering. A stress budget describes the modeled scenario. Losses can exceed it. Screenshots capture local Demo sessions using CoinGecko Pro or public GeckoTerminal data. Order tickets also use Jupiter quotes. Prices, availability and warnings vary by time and provider.

### Checking Quant and wallet results

The [Quant endpoint](src/app/api/quant/route.ts) matches the Solana pool address and token pair before calculation. It needs at least three consecutive closed UTC prices, and flags fewer than 14 returns. A missing requested PAXG series or a gap returns HTTP 422. A USD cash allocation uses a labeled constant USDC peg assumption unless USDC itself is the observed primary asset. Portfolio results rebalance daily without costs. Sharpe, Sortino and correlation can be undefined. The [calculation](src/lib/quant-pro.ts) returns a null ratio and a reason where applicable. Monte Carlo uses seed 42 by default and counts numerically clipped steps. A flat series stays flat.

The Assistant and Quant both interpolate the fifth percentile of sorted arithmetic returns at rank `0.05 × (n − 1)`, with ranks starting at zero. The API field `var95Pct` is a **signed return** per bar. A positive number means the observed fifth percentile was positive. Quant uses daily returns. The Assistant identifies daily or 4-hour bars and shows the worst observed bar separately. Short samples can miss severe losses.

A [wallet valuation](src/lib/wallet-ledger.ts) counts available balances, locked assets and debts once, keyed by mint and position. Recognized CLMM receipt NFTs count through their positions only. A partial valuation cannot support whole-wallet risk claims. Wallet audits are read-only when coverage is partial or **any active Kamino or CLMM position** exists, even if fully valued. Historical wallet and Assistant checks in `docs/` describe their dated runs. To test this copy offline after installing dependencies, run

```sh
pnpm exec vitest run financial-integrity observation-integrity quant-history-integrity demo-settlement wallet-snapshot wallet-execution
```

## Verification and deployment

```sh
pnpm test
pnpm run typecheck
pnpm lint
pnpm build
```

Run `pnpm exec vitest run src/lib/__tests__/assistant-` for the offline [intent](src/lib/__tests__/assistant-fidelity.test.ts), [conversation](src/lib/__tests__/assistant-conversation.test.ts) and [market](src/lib/__tests__/assistant-market.test.ts) checks. These cover simulated provider failures, both languages and recorded quote data. [Offline audit](docs/assistant-audit.md) and [12 real DeepSeek responses, browser checks and live quote evidence](docs/assistant-validation.md) are documented in Vietnamese. The [recorded completions](src/lib/__tests__/assistant-provider.test.ts) replay offline without an API key.

[Attribution tests](src/lib/__tests__/market-attribution.test.ts) distinguish the selected pool from the sell route. [Ticket tests](src/lib/__tests__/ticket-quote.test.ts) cover stale or mismatched responses. [Recorded quote tests](src/lib/__tests__/recorded-quotes.test.ts) reproduce a 50 USDC order crossing the 0.60% limit after selection.

The [trade preview tests](src/lib/__tests__/trade-preview.test.ts) check one-atom changes in token amounts, mint identities and missing data. [Market data tests](src/lib/__tests__/terminal-candles.test.ts) cover concurrent requests, throttling and cached timestamps.

[Live candle tests](src/lib/__tests__/live-candles.test.ts) cover shared subscriptions, disconnects, delayed data and candle rollover. [Credit guard tests](src/lib/__tests__/coingecko-budget.test.ts) exercise concurrent reservations, account depletion and provider outages.

The [Demo ledger tests](src/lib/__tests__/demo-roundtrip.test.ts) follow partial sales, reloads, cost basis and final PnL. [Strategy settlement tests](src/lib/__tests__/demo-settlement.test.ts) cover partial repayment, failed LP deposits, repeated execution, stale snapshots and storage failures. [Strategy simulation tests](src/lib/__tests__/demo-protocol.test.ts) reject mismatched quotes and incomplete RPC responses. [Jito sizing tests](src/lib/__tests__/demo-jito.test.ts) check base units and modeled stake pool fees.

The [regression suite](src/lib/__tests__/submission-guards.test.ts) covers quote floors, missing evidence and Demo funding. [Swap lifecycle tests](src/lib/__tests__/swap-lifecycle.test.ts) check amount, signer, confirmation and duplicate-order handling. The [transaction tests](src/lib/__tests__/mainnet-execution-integration.test.ts) use controlled fixtures. [RPC recovery tests](src/lib/__tests__/swap-recovery.test.ts) exercise node outages, delayed indexing and one-lamport discrepancies. [Wallet tests](src/lib/__tests__/wallet-snapshot.test.ts) cover missing balances and prices. No key or live funds are needed to run the suite.

With the local app running, the optional [unsigned check](scripts/check-unsigned-swap.mjs) requests a 1 USDC → JUP quote and a Mainnet simulation for the public dry-run address. It verifies the returned transaction has no signatures and prints the RPC slot and expiry. It never connects a wallet or submits a trade. This check requires live providers. The public account's balances, rate limits and available routes can change.

```sh
node scripts/check-unsigned-swap.mjs 3000
```

## Single-Node Deployment Only

Run one standalone Next.js process (`node server.js` in the container). Active assistant sessions, Undo revisions, rate limits, daily counters and stream subscriptions live in memory. A restart clears them. A tab presenting an unknown, expired or differently scoped session ID receives a new server-generated ID. The planner keeps up to 32 sessions per client IP and 200 in total. Replicas and multiple Node workers are unsupported.

The [process-wide concurrency limits](src/lib/concurrency-limit.ts) allow 12 simultaneous `/api/whiteboard-plan` turns, 6 `/api/terminal/compare` requests doing uncached work and 10 `/api/protocol-simulate` simulations. Excess requests receive HTTP 503 with `Retry-After: 5`. A streaming turn holds its slot until completion or cancellation and emits a keepalive every 15 seconds. Comparisons also allow 20 requests per IP per minute. The compare, cross-intel and tick routes each bound distinct in-flight lookups at 64. A full lookup table rejects new keys with HTTP 503 and `Retry-After: 3`.

The [RPC backoff](src/lib/rpc-backoff.ts) limits a pause to one method on a provider URL for RPC error `-32601` or an HTTP 429, 403 or 401 from `getTokenLargestAccounts`. For other methods, these HTTP errors pause the whole URL. A positive `Retry-After` sets the delay with a one-second minimum. Without a valid delay, the default is 60 seconds for 429 and five minutes for 403, 401 or `-32601`. Concurrent failures cannot shorten an existing pause.

For a VPS behind Nginx, Caddy or Traefik, bind the origin to loopback and overwrite client-supplied forwarding headers at the proxy before enabling `TRUST_PROXY_PLATFORM=proxy`. Keep direct access to the origin blocked. Without a trusted client IP, clients share a [rate-limit bucket](src/lib/rate-limit.ts).

```sh
docker build -t daneon .
docker run --rm --env-file .env.local -e TRUST_PROXY_PLATFORM=proxy -p 127.0.0.1:3000:3000 daneon
```

When deploying with DeepSeek translation enabled in `.env.local`, `LLM_MODEL=deepseek-flash` is the default and recommended DeepSeek API model ID (non-thinking mode is enforced automatically on `deepseek.com`).

Once the server is ready, run `curl -fsS http://127.0.0.1:3000/api/health` in another terminal. The container checks the application process on `PORT` (default `3000`). Test market data, simulation and wallet behavior separately.

The [image](Dockerfile) runs Node.js 22.14 Alpine as a non-root user. `tini` forwards `SIGTERM` and `SIGINT` to Node. The [shutdown hook](src/instrumentation.ts) sends active candle viewers a final `unavailable` snapshot and closes upstream WebSockets so Next.js can finish pending HTTP responses.

The production [CSP](next.config.ts) restricts browser fetches, SSE and form submissions to the same origin. The browser uses `/api/*` for provider requests. To serve HSTS from the app, rebuild with `docker build --build-arg ENABLE_HSTS=true -t daneon .`. Passing the flag at container startup leaves the built headers unchanged.

Terminate TLS and set HSTS at the reverse proxy. Redirect HTTP to HTTPS separately. Place this snippet inside the Nginx HTTPS `server` block with your certificate and key configured. It assumes clients connect directly to Nginx. The proxy replaces any upstream HSTS header and forwards SSE events without [response buffering](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_buffering).

```nginx
proxy_http_version 1.1;
proxy_set_header Host $host;
proxy_set_header Connection "";
proxy_set_header X-Forwarded-Proto $scheme;
proxy_set_header X-Forwarded-For $remote_addr;
proxy_set_header X-Real-IP $remote_addr;
proxy_hide_header Strict-Transport-Security;
add_header Strict-Transport-Security "max-age=31536000" always;

location = /api/terminal/candles/live {
    proxy_buffering off;
    proxy_read_timeout 360s;
    proxy_pass http://127.0.0.1:3000;
}

location = /api/whiteboard-plan {
    proxy_read_timeout 65s;
    proxy_pass http://127.0.0.1:3000;
}

location / {
    proxy_pass http://127.0.0.1:3000;
}
```

The snippet passed `nginx -t` on Nginx 1.31.11 and a loopback HTTPS check with a mock upstream for health, planner POST and unbuffered SSE. Run `nginx -t` against your complete configuration before reloading it. Check that the first SSE event arrives while the connection is still open and that the origin receives the actual client IP even if a request supplies its own `X-Forwarded-For`.
