// Run with Node only. Do not import the application, its calculators or any environment variables.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const read = file => readFileSync(new URL("../" + file, import.meta.url));
const expected = JSON.parse(read("docs/replay-manifest.json"));
const { cashMint, baseMint, costLimitBps, quoteSlippageBps, sellPoolLimitBps } = expected;
const sol = "So11111111111111111111111111111111111111112";
assert.equal(expected.appVersion, JSON.parse(read("package.json")).version);
assert.equal(expected.network, "solana");
assert.deepEqual([expected.cashDecimals, costLimitBps, quoteSlippageBps, sellPoolLimitBps], [6, 60, 50, 5]);
assert.deepEqual(expected.captures.map(x => x.case), ["earlier", "refresh", "pool-limit"]);

function atoms(value) {
  assert.equal(typeof value, "string");
  assert.match(value, /^[1-9]\d{0,19}$/);
  const n = BigInt(value);
  assert(n < 2n ** 64n);
  return n;
}

function leg(q, input, output, detailed) {
  assert.equal(q.inputMint, input);
  assert.equal(q.outputMint, output);
  assert.equal(q.slippageBps, quoteSlippageBps);
  assert(Number.isSafeInteger(q.contextSlot) && q.contextSlot > 0);
  assert(Number.isFinite(Date.parse(q.fetchedAt)));
  if (detailed) assert.equal(q.swapMode, "ExactIn");
  else {
    assert.equal(q.source, "jupiter-live");
    assert.equal(q.outputDecimals, 6);
  }
  const floor = atoms(q.otherAmountThreshold);
  const out = atoms(q.outAmount);
  assert(floor <= out && floor >= out * BigInt(10000 - q.slippageBps) / 10000n);
  let mint = input, amount = atoms(q.inAmount);
  for (const hop of q.routePlan) {
    assert(hop.ammKey && hop.dexLabel);
    assert.equal(hop.inputMint, mint);
    mint = hop.outputMint;
    if (detailed) {
      assert.equal(atoms(hop.inAmount), amount);
      amount = atoms(hop.outAmount);
    } else assert.equal(hop.percent, 100);
  }
  assert.equal(mint, output);
  if (detailed) assert.equal(amount, out);
}

let count = 0;
for (const meta of expected.captures) {
  const raw = read(meta.file);
  assert.equal(createHash("sha256").update(raw).digest("hex"), meta.sha256, "Changed file " + meta.file);
  const data = JSON.parse(raw);
  const detailed = meta.case === "pool-limit";
  const pool = data.selected?.pool ?? data.pool;
  assert.equal(pool.address ?? pool.attributes.address, meta.pool);
  assert.equal(pool.source ?? data.source, "coingecko-pro");
  assert.equal(meta.poolSource, "coingecko-pro");
  assert.equal(pool.observedAt ?? Date.parse(pool.fetchedAt ?? data.poolObservedAt), Date.parse(meta.poolObservedAt));
  assert.equal(data.asOf ?? data.poolObservedAt ?? null, meta.asOf);
  if (detailed) {
    assert.equal(pool.id, "solana_" + meta.pool);
    assert.equal(pool.relationships.base_token.data.id, "solana_" + baseMint);
    assert.equal(pool.relationships.quote_token.data.id, "solana_" + sol);
    assert.equal(pool.attributes.reserve_in_usd, meta.reserveUsd);
  } else {
    assert.equal(pool.baseMint ?? pool.base, baseMint);
    assert.equal(pool.quoteMint ?? pool.quote, sol);
  }
  const pairs = data.refreshed ? [...data.orders, data.refreshed] : data.orders;
  assert.equal(pairs.length, meta.quotes.length);
  for (const [i, { entry, exit }] of pairs.entries()) {
    leg(entry, cashMint, baseMint, detailed);
    leg(exit, baseMint, cashMint, detailed);
    assert.equal(entry.outAmount, exit.inAmount);
    const age = Date.parse(exit.fetchedAt) - Date.parse(entry.fetchedAt);
    assert(age >= 0 && age < 30000);
    const spent = atoms(entry.inAmount), back = atoms(exit.outAmount);
    const scaled = (spent - back) * 10_000_000_000n;
    assert.equal(scaled % spent, 0n, "Recorded percentages should be exact at 8 decimal places");
    const costPct = (Number(scaled / spent) / 1e8).toFixed(8);
    const fits60bps = back * 10000n >= spent * BigInt(10000 - costLimitBps);
    const row = { buyAt: entry.fetchedAt, sellAt: exit.fetchedAt, buySlot: entry.contextSlot,
      sellSlot: exit.contextSlot, spentRaw: entry.inAmount, tokenRaw: entry.outAmount,
      returnedRaw: exit.outAmount, costPct, fits60bps };
    if (detailed) {
      assert.equal(exit.routePlan[0].ammKey, meta.pool);
      assert.equal(exit.routePlan[0].outputMint, sol);
      const [whole, fraction] = meta.reserveUsd.split(".");
      const denominator = 10n ** BigInt(fraction.length);
      row.firstSellPoolOverCap = spent * 10000n * denominator >
        BigInt(whole + fraction) * 1_000_000n * BigInt(sellPoolLimitBps);
    }
    assert.deepEqual(row, meta.quotes[i]);
    count++;
    console.log(meta.case, exit.fetchedAt, entry.inAmount, "->", exit.outAmount, "USDC atoms",
      costPct + "%", fits60bps ? "within 60 bp" : "above 60 bp",
      detailed ? (row.firstSellPoolOverCap ? "above 5 bp of TVL" : "other hop unknown") : "");
  }
}
assert.equal(count, 10);
console.log("Verified 3 file hashes and 10 recorded quote pairs. No transaction was evaluated or submitted.");
