# DaNeon demo · Why flag a 50 USDC swap?

**1 min 37 s · Solana · Demo wallet · No order placed.** The video combines two dated replays with the December 13 terminal session behind the first comparison. The camera zooms and holds frames for readability. The English voice is synthetic. Times in the terminal are local to UTC+7 unless marked UTC.

## 0:00 · Change one filter

In **Demo**, click **See why** or append `?replay=exit` to the app URL. If you closed the banner, use **Exit replay** in the footer. No wallet is required. [Desktop](../public/screenshots/20-exit-replay.png) · [Phone](../public/screenshots/22-replay-mobile.png)

The dialog opens with **+ TVL cap** active (`0/3`). Switch to **Cost only** and back to **+ TVL cap**. These are three two-way Jupiter quotes for Punch at slot 480933676, captured on December 13, 2026 around 08:03:01 UTC. Both views use the very same quotes.

| Spend (USDC) | Sell back (USDC) | Round-trip cost | Share of Meteora TVL | Cost ≤ 0.60% | Also require each pool ≤ 0.05% |
|---:|---:|---:|---:|:---:|:---:|
| 50 | 49.702553 | 0.594894% | 0.0859% | Yes | No |
| 100 | 99.355518 | 0.644482% | 0.1718% | No | No |
| 200 | 198.252459 | 0.8737705% | 0.3436% | No | No |

**One qualifying order becomes zero.** At 50 USDC, the cost is `(1 − 49.702553 ÷ 50) × 100 = 0.594894%`. CoinGecko Pro reported $58,207.8778 in the [Meteora DLMM sell pool](https://www.geckoterminal.com/solana/pools/AaCGocTxrRjqqRPsncCAYBGZJPS2faqsJzdpDizFufss). All the input flows through that pool, so its order share is `50 ÷ 58,207.8778 × 100 ≈ 0.085899%`. This exceeds the example cap even without a confirmed TVL for BisonFi.

Open **Show the math and sources** to inspect the amounts, time and slot. The limits are user choices. TVL measures pool inventory. It cannot guarantee a fill or quantify the liquidity available at the quoted price. The calculation assumes 1 USDC ≈ $1, before network fees and execution slippage.

## 0:36 · Trace the original terminal session

**View current order** returns to the existing ticket. It does not copy a historical amount, change any order settings or submit a trade. To check this market again, search the PumpSwap address below and verify the base mint. [See the original ticket](../public/screenshots/21-route-alert.png).

1. Enter **200 USDC**, open **Exit intelligence** and set **Cost limit** to **0.60%**.
2. Enter **0.05** in **Max share per sell pool (%)**. Expand the 50 USDC row under **Buy / sell impact** and compare the pools in the two directions.
3. In the recorded session the chart was PumpSwap. The sale used Meteora DLMM followed by BisonFi. The matched Meteora pool showed a **51.92% drop** in hourly volume against the prior five-hour average. The BisonFi reserve estimate was excluded. A known overage fails the cap even if another hop is unverified. Otherwise a missing hop makes coverage incomplete.

Today's quotes, volumes and venues will vary. A volume signal is advisory. The comparison filters by the cost limit and optional TVL cap. These criteria do not grant signing authority.

## 1:09 · Recheck a quote after 22 seconds

Switch to **Quote refresh**. This replay is from **December 12**, a different session. Change the limit to **0.75%**. Both costs fit but the original PumpSwap volume warning remains. The two prices do not establish what caused the change.

### December 12 evidence · pool identity

Stay in **Demo**. In **Assistant → Trending pools** (in a new Assistant chat), choose [Punch/SOL on PumpSwap](https://www.geckoterminal.com/solana/pools/A6KHMiFzn9AM7VKBtVP4fZNY9bCo2jP63R9dphaW1vrq) or search the pool address if it has left the list. Verify the mint. Pools with similar symbols can be unrelated.

- Pool `A6KHMiFzn9AM7VKBtVP4fZNY9bCo2jP63R9dphaW1vrq`
- Base mint `NV2RYH954cTJ3ckFUpvfqaQXU4ARqqDH3562nFSpump`
- Pool quote mint `So11111111111111111111111111111111111111112` (wrapped SOL)

The ticket spends USDC. Jupiter can route it through several other pools. CoinGecko reported about $6.45M in 24h volume and $354.8K in pool liquidity. A turnover ratio of 18.2× measures past activity. It cannot establish the depth available at a given price.

### December 12 evidence · three sizes

The older screenshots below show **Compare sizes**, now called **Exit intelligence**. Leave the optional TVL cap blank to reproduce this cost-only comparison.

Enter **200 USDC → Compare sizes**. Set **Cost limit** to **0.60%**. This only recalculates the comparison. Each buy has a separate reverse quote that sells the full expected output. The first three rows were requested at 11:51:33 UTC. The last row is a later quote.

| Spend (USDC) | Buy quote (Punch) | Sell back (USDC) | Change (USDC) | Cost | Fits 0.60%? |
| ---: | ---: | ---: | ---: | ---: | :--- |
| 50 | 18,862.954127 | 49.893060 | −0.106940 | 0.213880% | Yes |
| 100 | 37,690.889980 | 99.665415 | −0.334585 | 0.334585% | Yes |
| 200 | 75,226.830981 | 198.808752 | −1.191248 | 0.595624% | Yes |
| 50, refreshed | 18,682.060134 | 49.669849 | −0.330151 | 0.660302% | No |

[See the cost comparison](../public/screenshots/14-punch-market.png). The 200 USDC cost rounds to 0.60% on screen. Its exact cost is below the limit. The first two entries and exits used slot 480594996. The larger entry and exit used slots 480594980 and 480594982. These are independent quotes. They do not simulate price changes caused by executing the first leg. Network fees and execution slippage are excluded.

### Read the warning

Open **View evidence**. [The pool observations](../public/screenshots/15-punch-evidence.png) show three separate facts.

- The latest hour traded **$30,510.12** versus **$67,427.90** per hour over the prior five hours, down **54.75%**. There were 159 buys and 147 sells in the latest hour.
- CoinGecko flagged **3 of 300** swaps in a sample spanning approximately 10:58–11:51. Sells made up **45.67% by USD value** in that sample. Its scope and units differ from the hourly counts. Flags alone cannot establish manipulation.
- The liquidity event feed reported **$0 added and $0 removed** over 24 hours. Lower trading volume did not establish a liquidity withdrawal. The Top 10 share was **16.761%**, below the concentration alert.

### Stress the original amount

Open **Price stress & holders**. The [historical view](../public/screenshots/17-punch-stress.png) includes **164 of 168** adjacent hourly returns in seven days. The 5th percentile was **−8.93%**. The worst observed hour was **−24.42%**, a price-only change of **−$48.84** at $200. The worst of 30 observed daily returns was **−26.30%**. Amounts use unrounded returns and assume 1 USDC ≈ $1. Changes exclude fees, slippage and intrabar extremes. The largest holder accounted for about 6.68% of supply. Account counts do not establish the number of independent owners.

### Trace the exit

Expand **Buy / sell impact** on the 50 USDC row. [View both routes](../public/screenshots/16-punch-routes.png). DaNeon verified three of four hops against CoinGecko by address and mint pair. The buy crossed Meteora DLMM Pro and Meteora DLMM. The sell crossed PumpSwap (Jupiter label **Pump.fun Amm**) and BisonFi. The PumpSwap address matched the selected pool. The BisonFi hop remained unverified. The 100 and 200 USDC routes each had two matched hops out of four.

### Request a fresh quote

Select **Use size** for 50 USDC. At 11:51:55 UTC, slot 480595101, the [fresh ticket](../public/screenshots/19-punch-requote.png) returned **49.669849 USDC**. That exceeded the comparison budget. No buy button was pressed. The trader chose to stop. The warning cannot explain why prices or routes changed.

In the current ticket, **Sell-back at selection** keeps the quote you picked next to the current resale. **Cost crossed limit** means the original quote fit and the current one exceeds your limit, even if both percentages look the same after rounding. Any TVL cap is rechecked on the current sell route. The BisonFi estimate opt-in ends when the dialog closes.

On a phone, switch to **Order** and tap the warning to expand it. [This mobile capture](../public/screenshots/18-punch-mobile.png) came from a later live session, so its numbers differ.

## Evidence rules

These are DaNeon review thresholds. They do not estimate the probability of a loss. [Inspect the thresholds](../src/lib/market-risk/policy.ts) and [how warnings are selected](../src/lib/market-risk/evaluate.ts).

| Scope | Observation and rule |
| --- | --- |
| Pool activity | Compute `(volume6h − volume1h) / 5` only with a positive baseline, six hours of pool age and at least 100 trades in the preceding five hours. Flag a decline of 50% or more. Flag a sell share of at least 70% by count with at least 30 trades in the last hour when the traded mint is the pool base. |
| Selected pool trades | Request [up to 300 swaps](https://docs.coingecko.com/reference/pool-trades-contract-address) with `include_anomalous=true` on Pro. Show any explicit flag. Flag a single address accounting for at least 50% by USD volume with at least 30 observations. An address can represent a router. |
| LP flows | For [supported Solana DEXes](https://docs.coingecko.com/reference/pool-liquidity-events-contract-address), PumpSwap and Meteora DAMM v2, check the most recent 50 events on Pro. Flag net withdrawals over one or 24 hours of at least 10% of current pool liquidity. If pagination cuts through a window its total is unknown. USD event values divided by current reserve are a scale comparison, not a measured percentage drop in TVL. |
| Token | [Top 10 share](https://docs.coingecko.com/reference/token-info-contract-address) is measured against total supply. Flag from 40%, with the high band at 80%. Exchange accounts, treasuries and pools may be included. The separate order checklist prefers Solana RPC token accounts when available. Those figures can differ. |
| Routes | Match exact AMM keys and both mints in either direction. The [provider](../src/lib/market-risk/provider.ts) batches up to 12 additional unique addresses and requests LP events for at most two additional eligible pools touching the mint. A match establishes identity only. The selected pool's trade sample stays scoped to that pool. |
| Price history | On demand, read [USD OHLCV](https://docs.coingecko.com/reference/pool-ohlcv-contract-address) for the selected pool. Require the latest completed UTC close and at least 90% of adjacent pairs. Use nearest rank for the 5th percentile. Skip gaps. [Holder history](https://docs.coingecko.com/reference/token-holders-chart-token-address) and [largest holder](https://docs.coingecko.com/reference/top-token-holders-token-address) are separate Pro reads. |

Live pool, route, trade and LP evidence expires after two minutes. A trade sample also needs a swap in the past hour. Holder distribution needs an update in the past day. A provider outage, unsupported DEX, absent field or unknown route never means zero risk. The comparison expires after 30 seconds. Missing quotes leave costs unpriced. Missing market evidence leaves the quote independent and marks the gap.

### Check the recording offline

Run after [local setup](../README.md#run-locally).

```sh
pnpm exec vitest run src/lib/__tests__/{exit-replay,recorded-quotes,market-risk,market-risk-api}.test.ts
```

The [December 13 extract](../src/lib/replay/punch-pool-limit.json) stores the relevant CoinGecko fields and six exact Jupiter quote legs. [The replay tests](../src/lib/__tests__/exit-replay.test.ts) check the decision, missing TVL, pool identity, time window and amount boundaries. The [December 12 extract](../src/lib/replay/punch-market.json) contains eight legs and normalized observations. [The quote tests](../src/lib/__tests__/recorded-quotes.test.ts) recompute the costs and warnings. They do not re-fetch the original 300 swaps or reconstruct the candle series. The server passes summaries to the Demo UI. Recorded data never replace a live feed, a quote or a wallet balance.

[Powered by CoinGecko API](https://www.coingecko.com/en/api) · [Jupiter quotes](https://developers.jup.ag/docs/swap/v1/get-quote) · [Solana execution boundaries](../README.md#how-solana-is-used)
