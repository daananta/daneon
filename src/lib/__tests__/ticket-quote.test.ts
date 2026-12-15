import { afterEach, expect, it, vi } from "vitest";
import { quoteIsCurrent, readTicketQuote, ticketParams } from "../ticket-quote";
import capture from "../replay/punch-market.json";

const { entry } = capture.orders[0];
const intent = {
  inputMint: entry.inputMint, outputMint: entry.outputMint,
  amountRaw: entry.inAmount, slippageBps: entry.slippageBps,
};
const params = ticketParams(intent, 6, 6, 12000.1, 25);

function read(change: Record<string, unknown>, signal = new AbortController().signal) {
  const quote = { ...entry, observedAt: Date.now(), network: "solana", inputDecimals: 6, dexLabels: ["Meteora"], ...change };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json(
        { quote, fetchedAt: new Date(quote.observedAt).toISOString() },
        { headers: { Date: new Date(Date.now()).toUTCString() } },
      ),
    ),
  );
  return readTicketQuote(params, signal);
}
afterEach(() => vi.unstubAllGlobals());

it("preserves exact amounts and omits unknown decimal scales rather than guessing", async () => {
  const request = new URLSearchParams(ticketParams(intent, null, 0, 12000.1, 25));
  expect(request.has("inputDecimals")).toBe(false);
  expect(request.get("outputDecimals")).toBe("0");
  expect(request.get("poolReserveUsd")).toBe("12000.1");
  expect(request.get("amountRaw")).toBe(entry.inAmount);
  expect((await read({})).outAmount).toBe(entry.outAmount);
});

it("keeps no-route feedback but never interprets it as an executable fill", async () => {
  const missing = { source: "amm-fallback", outAmount: "0", routePlan: [], otherAmountThreshold: null };
  expect((await read(missing)).source).toBe("amm-fallback");
  await expect(read({ ...missing, outAmount: "1" })).rejects.toThrow();
});

it("discards mismatched tickets and malformed display data before rendering", async () => {
  for (const invalid of [{ network: "other" }, { network: undefined }, { observedAt: undefined }, { inputMint: "other" }, { outputMint: "other" }, { inAmount: "1" },
      { inputDecimals: 9 }, { outputDecimals: 8 }, { slippageBps: 10 }, { priceImpactPct: null }, { otherAmountThreshold: "1" },
      { routePlan: [] }, { routePlan: [null] }, { routePlan: [{}] }, { source: "identity" }]) {
    await expect(read(invalid)).rejects.toThrow();
  }
  const stopped = new AbortController();
  stopped.abort();
  await expect(read({}, stopped.signal)).rejects.toMatchObject({ name: "AbortError" });
});

it("matches the 20s entry window and does not resurrect a future receipt", () => {
  const at = Date.parse(capture.asOf);
  expect(quoteIsCurrent(at, at + 20_000)).toBe(true);
  for (const invalid of [null, 0, at + 1, at - 20_001, NaN]) expect(quoteIsCurrent(invalid, at)).toBe(false);
});
