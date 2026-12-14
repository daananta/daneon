import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST as simulateTerminal } from "@/app/api/jupiter-simulate/route";
import { simulateVersionedTxBase64 } from "../protocol-tx/rpc";
import { POST } from "@/app/api/protocol-simulate/route";
import { PROTOCOL_PROGRAM_IDS, verifiedDemoSwap } from "../protocol-simulate";
import { SOL_MINT, USDC_MINT } from "../solana-onchain";

const sell = {
  protocol: "jupiter", inputMint: SOL_MINT, outputMint: USDC_MINT,
  inputAmountUi: 1.741149847, amountUsd: 100, slippageBps: 50,
};
const quote = {
  inputMint: SOL_MINT, outputMint: USDC_MINT, swapMode: "ExactIn",
  inAmount: "1741149847", outAmount: "99988272", otherAmountThreshold: "99488330",
  slippageBps: 50, priceImpactPct: "0.001", routePlan: [{ swapInfo: { label: "Orca" } }],
};
const logs = [`Program ${PROTOCOL_PROGRAM_IDS.jupiter.programId} invoke [1]`];

function provider(q: Record<string, unknown> = quote, value: object = { err: null, logs }, slot = 42) {
  const fetcher = vi.fn(async (url: string, options?: RequestInit) => {
    if (url.includes("/quote?")) return Response.json(q);
    if (url.endsWith("/swap")) return Response.json({ swapTransaction: "unsigned-fixture" });
    if (JSON.parse(String(options?.body)).method !== "simulateTransaction") throw Error("Unexpected request");
    return Response.json({ result: { context: { slot }, value } });
  });
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}
async function simulate(overrides: object = {}) {
  const res = await POST(new NextRequest("http://localhost/api/protocol-simulate", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...sell, ...overrides }),
  }));
  return { status: res.status, body: await res.json() };
}
afterEach(() => { vi.unstubAllGlobals(); });

describe("Strategy Jupiter simulation before Demo settlement", () => {
  it("keeps all 9 input and 6 output decimals and identifies both mints", async () => {
    const fetcher = provider();
    const { body } = await simulate();
    expect(body).toMatchObject({
      ok: true, slot: 42, priceImpactPct: 0.1, inAmountUi: 1.741149847, outAmountUi: 99.988272,
      inputMint: SOL_MINT, outputMint: USDC_MINT, inputDecimals: 9, outputDecimals: 6,
    });
    expect(fetcher.mock.calls[0][0]).toContain("amount=1741149847");
  });
  it("binds settlement to the intended mint pair, amount, signer and result", async () => {
    provider();
    const { body } = await simulate();
    const order = { ...sell, sell: true, tokenQty: sell.inputAmountUi };
    expect(verifiedDemoSwap(body, order)).toMatchObject({ outAmountUi: 99.988272 });
    for (const changes of [
      { inAmountUi: 1.741149846 }, { outAmountUi: null }, { outAmountUi: 99.9882721 },
      { inputMint: USDC_MINT }, { outputMint: SOL_MINT }, { outputDecimals: undefined },
      { simulatedSigner: SOL_MINT }, { slot: null }, { ok: false }, { programIdsInvoked: [] },
    ]) expect(verifiedDemoSwap({ ...body, ...changes }, order)).toBeNull();
  });
  it("charges precisely the same USDC amount that was quoted on buys", async () => {
    const buy = { inputMint: USDC_MINT, outputMint: SOL_MINT, amountUsd: 100 };
    provider({ ...quote, ...buy, inAmount: "100000000", outAmount: "1741149847", otherAmountThreshold: "1732444100" });
    const { body } = await simulate({ ...buy, inputAmountUi: undefined });
    expect(verifiedDemoSwap(body, { ...buy, sell: false })).toMatchObject({ outAmountUi: 1.741149847 });
    expect(verifiedDemoSwap(body, { ...buy, sell: false, amountUsd: 99.99 })).toBeNull();
  });
  it.each([{ inAmount: "1741149848" }, { outputMint: SOL_MINT }, { otherAmountThreshold: "1" },
    { priceImpactPct: undefined }, { priceImpactPct: "-0.01" }, { priceImpactPct: false },
    { routePlan: [] }, { swapMode: "ExactOut" }, { slippageBps: 51 },
    { outAmount: "9007199254740993", otherAmountThreshold: "9007199254740992" }])(
    "does not build a swap on mismatched or lossy quote %j", async (patch) => {
      const fetcher = provider({ ...quote, ...patch });
      expect((await simulate()).body.ok).toBe(false);
      expect(fetcher).toHaveBeenCalledTimes(1);
    });
  it.each([0, -1, 0.0000000001, 1.7411498479, 1e11])("does not substitute another size for %s SOL", async (inputAmountUi) => {
    const fetcher = provider();
    expect((await simulate({ inputAmountUi })).body.ok).not.toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it.each([
    [{ err: null, logs: [] }, 42],
    [{ logs }, 42],
    [{ err: null, logs }, 0],
    [{ err: { InstructionError: [0, { Custom: 6001 }] }, logs }, 42],
  ] as const)("never verifies incomplete or rejected RPC evidence %j", async (value, slot) => {
    provider(quote, value, slot);
    expect((await simulate()).body.ok).toBe(false);
    const terminal = await simulateTerminal(new NextRequest("http://localhost/api/jupiter-simulate", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ inputMint: SOL_MINT, outputMint: USDC_MINT, amountRaw: quote.inAmount, slippageBps: 50 }),
    }));
    expect(terminal.status).toBe(200);
    expect((await terminal.json()).ok).toBe(false);
    const direct = await simulateVersionedTxBase64({
      txBase64: "unsigned-fixture", targetProgramId: PROTOCOL_PROGRAM_IDS.jupiter.programId, dryRunMode: true,
    });
    expect(direct.ok).toBe(false);
  });
});
