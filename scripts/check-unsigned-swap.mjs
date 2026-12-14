// Opt-in local integration check. No wallet provider, keys, signing or send endpoint.
import assert from "node:assert/strict";
import { VersionedTransaction } from "@solana/web3.js";

const port = Number(process.argv[2] ?? 3000);
assert(Number.isInteger(port) && port > 0 && port <= 65535, "Invalid local port");
const app = `http://127.0.0.1:${port}/api`;
const payer = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const intent = {
  inputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  outputMint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
  amountRaw: "1000000", slippageBps: 50,
};
const options = { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(35_000) };
const query = new URLSearchParams({ ...intent, inputDecimals: 6, outputDecimals: 6 });
const quoteResponse = await fetch(`${app}/jupiter-quote?${query}`, options);
assert(quoteResponse.ok, `Quote HTTP ${quoteResponse.status}`);
const { quote } = await quoteResponse.json();
assert.equal(quote?.source, "jupiter-live");
assert.equal(quote.inputMint, intent.inputMint);
assert.equal(quote.outputMint, intent.outputMint);
assert.equal(quote.inAmount, intent.amountRaw);
assert(BigInt(quote.otherAmountThreshold) > 0);
const response = await fetch(`${app}/jupiter-swap`, {
  ...options, method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    ...intent, userPublicKey: payer, expectedOutAmountRaw: quote.outAmount,
    minimumOutAmountRaw: quote.otherAmountThreshold,
  }),
});
const result = await response.json();
assert(response.ok, `Unsigned build blocked (HTTP ${response.status}, ${result.code ?? "upstream unavailable"})`);
const tx = VersionedTransaction.deserialize(Buffer.from(result.swapTransaction, "base64"));
assert.equal(tx.signatures.length, 1);
assert(tx.signatures[0].every(b => b === 0));
assert.equal(tx.message.staticAccountKeys[0].toBase58(), payer);
assert(BigInt(result.otherAmountThreshold) >= BigInt(quote.otherAmountThreshold));
const sim = result.simulation;
assert.equal(sim.ok, true);
assert.equal(sim.rpcErr, null);
assert.equal(sim.targetProgramInvoked, true);
assert(sim.programIdsInvoked.includes("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"));
assert(Number.isSafeInteger(sim.slot) && sim.slot > 0);
assert(result.lastValidBlockHeight - sim.currentBlockHeight >= 15);
console.log("Unsigned USDC → JUP simulation passed", {
  slot: sim.slot, units: sim.unitsConsumed, outRaw: result.outAmount,
  blockHeight: sim.currentBlockHeight, expiry: result.lastValidBlockHeight,
});
