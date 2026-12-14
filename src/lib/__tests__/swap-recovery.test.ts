import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { getBase58Decoder } from "@solana/kit";
import { PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { createCloseAccountInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { GET as confirm } from "@/app/api/solana-confirm/route";
import { SOL_MINT, USDC_MINT, TOKEN_PROGRAM_ID, fetchJupiterDirectSwapQuote } from "../solana-onchain";
import { PUBLIC_DRY_RUN_SIGNER } from "../jupiter-simulate";
import { PROTOCOL_PROGRAM_IDS } from "../protocol-simulate";
import { swapMessageHash } from "../swap-intent";
import { fetchWithJupiterKey } from "../jupiter-gateway";
import { resetRateLimitStore } from "../rate-limit";

const wallet = PUBLIC_DRY_RUN_SIGNER;
const slot = 75;
const envelope = (result: unknown, id = 1) => Response.json({ jsonrpc: "2.0", id, result });
const status = { slot, err: null, confirmationStatus: "confirmed" };
const request = (params = {}) => confirm(new NextRequest("http://localhost/api/solana-confirm?" +
  new URLSearchParams({ signature: "5".repeat(88), lastValidBlockHeight: "41", ...params })));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  resetRateLimitStore();
});

describe("confirmation during RPC lag and failures", () => {
  it.each([{}, { value: [] }, { value: [{ slot, confirmationStatus: "confirmed" }] },
    { value: [{ ...status, slot: 0 }] }, { value: [{ ...status, err: false }] },
    { value: [{ ...status, confirmationStatus: "unknown" }] },
  ])("keeps incomplete evidence out of the ledger %j", async bad => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => envelope(bad));
    expect((await request()).status).toBe(502);
  });

  it("finds an indexed signature even if a lagging node sees an expired blockhash", async () => {
    vi.stubEnv("SOLANA_RPC_URL", "");
    const rpc = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(envelope({ value: [null] }))
      .mockResolvedValueOnce(envelope(42, 2))
      .mockResolvedValueOnce(envelope({ value: [status] }));
    expect(await (await request()).json()).toMatchObject({ status: "confirmed", slot });
    expect(rpc.mock.calls.map(([, opts]) => JSON.parse(String(opts?.body)).method))
      .toEqual(["getSignatureStatuses", "getBlockHeight", "getSignatureStatuses"]);
  });

  it("fails over on a timeout or mixed error/result and never finalizes a processed error", async () => {
    vi.stubEnv("SOLANA_RPC_URL", "https://node.invalid");
    vi.spyOn(globalThis, "fetch")
      .mockRejectedValueOnce(new DOMException("timeout", "TimeoutError"))
      .mockResolvedValueOnce(Response.json({ id: 1, jsonrpc: "2.0", result: { value: [status] }, error: { code: 1 } }))
      .mockResolvedValueOnce(envelope({ value: [{ slot, confirmationStatus: "processed", err: "BlockhashNotFound" }] }));
    expect(await (await request()).json()).toMatchObject({ status: "pending" });
  });
});

// Offline RPC wire fixture. Deterministic marker bytes, no private key or signing.
async function nativeFixture(sell: boolean) {
  const payer = new PublicKey(wallet);
  const wsol = getAssociatedTokenAddressSync(new PublicKey(SOL_MINT), payer, true);
  const usdc = getAssociatedTokenAddressSync(new PublicKey(USDC_MINT), payer, true);
  const route = new TransactionInstruction({
    programId: new PublicKey(PROTOCOL_PROGRAM_IDS.jupiter.programId),
    keys: [wsol, usdc, new PublicKey(USDC_MINT)].map(pubkey => ({ pubkey, isSigner: false, isWritable: true })),
  });
  const message = new TransactionMessage({
    payerKey: payer, recentBlockhash: "11111111111111111111111111111111",
    instructions: [route, createCloseAccountInstruction(wsol, payer, payer)],
  }).compileToLegacyMessage();
  const tx = new VersionedTransaction(message);
  tx.signatures[0].fill(7);
  const signature = getBase58Decoder().decode(tx.signatures[0]);
  const keys = message.staticAccountKeys.map(k => k.toBase58());
  const ata = keys.indexOf(usdc.toBase58());
  const sol = keys.indexOf(wsol.toBase58());
  const pool = keys.indexOf(USDC_MINT);
  const pre = keys.map(() => 0);
  const post = [...pre];
  const rent = 2039280, fee = 7891, amount = 10_000_001;
  pre[0] = 50_000_000;
  pre[ata] = sell ? 0 : rent;
  post[ata] = rent;
  post[0] = pre[0] + (sell ? -amount - rent : amount) - fee;
  const row = (amount: string) => ({
    accountIndex: ata, mint: USDC_MINT, owner: wallet, uiTokenAmount: { amount, decimals: 6 },
  });
  const data = Buffer.alloc(9);
  data[0] = 3;
  data.writeBigUInt64LE(BigInt(amount), 1);
  const transfer = {
    programIdIndex: keys.indexOf(TOKEN_PROGRAM_ID), accounts: sell ? [sol, pool, 0] : [pool, sol, 0],
    data: getBase58Decoder().decode(data),
  };
  const result = {
    slot, transaction: [Buffer.from(tx.serialize()).toString("base64"), "base64"],
    meta: {
      fee, err: null, preBalances: pre, postBalances: post,
      preTokenBalances: sell ? [] : [row("3000000")],
      postTokenBalances: [row(sell ? "500000" : "2500000")],
      innerInstructions: [{ index: 0, instructions: [transfer] }],
    },
  };
  const query = {
    wallet, signature, inputMint: sell ? SOL_MINT : USDC_MINT, outputMint: sell ? USDC_MINT : SOL_MINT,
    messageHash: await swapMessageHash(message.serialize()),
  };
  const rpc = vi.spyOn(globalThis, "fetch").mockImplementation(async (_, options) => {
    const body = JSON.parse(String(options?.body));
    return body.method === "getSignatureStatuses" ? envelope({ value: [status] }) :
      body.method === "getTransaction" && body.params[1].encoding === "base64" ? envelope(result) :
        new Response(null, { status: 400 });
  });
  return { query, result, rpc, sol };
}

describe("native SOL reconciliation", () => {
  it.each([true, false])("separates token amount, fee and ATA rent (sell SOL = %s)", async sell => {
    const { query } = await nativeFixture(sell);
    const data = await (await request(query)).json();
    expect(data.receipt).toEqual({
      spentRaw: sell ? "10000001" : "500000", receivedRaw: sell ? "500000" : "10000001",
      inputDecimals: sell ? 9 : 6, outputDecimals: sell ? 6 : 9,
      feeLamports: 7891, unitsConsumed: null,
    });
  });

  it("withholds the fill on another message, missing CPI, existing WSOL or a one-lamport discrepancy", async () => {
    const { query, result, sol } = await nativeFixture(false);
    const read = async (patch = {}) => (await request({ ...query, ...patch })).json();
    expect(await read({ messageHash: "a".repeat(64) })).toMatchObject({ messageMismatch: true, receipt: null });
    expect((await read({ signature: "5".repeat(88) })).receipt).toBeNull();
    result.meta.postBalances[0]--;
    expect((await read()).receipt).toBeNull();
    result.meta.postBalances[0]++;
    result.meta.preBalances[sol] = 1;
    expect((await read()).receipt).toBeNull();
    result.meta.preBalances[sol] = 0;
    result.meta.innerInstructions = [];
    expect((await read()).receipt).toBeNull();
  });

  it("does not revert a confirmed signature when transaction indexing lags", async () => {
    const { query, rpc } = await nativeFixture(true);
    vi.stubEnv("SOLANA_RPC_URL", "");
    rpc.mockResolvedValueOnce(envelope({ value: [status] })).mockResolvedValueOnce(envelope(null))
      .mockResolvedValueOnce(envelope({ value: [null] })).mockResolvedValueOnce(envelope(100, 2));
    expect(await (await request(query)).json()).toMatchObject({ status: "confirmed", receipt: null });
    rpc.mockResolvedValueOnce(envelope({ value: [{ ...status, confirmationStatus: "finalized" }] }))
      .mockResolvedValueOnce(envelope(null));
    expect(await (await request(query)).json()).toMatchObject({ status: "finalized", receipt: { spentRaw: "10000001" } });
  });
});

describe("Jupiter reads under load", () => {
  const url = "https://api.jup.ag/swap/v1/quote?amount=100";
  it("retries only a transient read and respects the original deadline", async () => {
    const mock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(null, { status: 429, headers: { "Retry-After": "0" } }))
      .mockResolvedValueOnce(Response.json({ fresh: true }))
      .mockResolvedValueOnce(new Response(null, { status: 429, headers: { "Retry-After": "10" } }))
      .mockResolvedValueOnce(new Response(null, { status: 502 }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    expect(await (await fetchWithJupiterKey(url, {})).json()).toEqual({ fresh: true });
    expect((await fetchWithJupiterKey(url, {})).status).toBe(429);
    expect((await fetchWithJupiterKey("https://api.jup.ag/swap/v1/swap", { method: "POST" })).status).toBe(502);
    const controller = new AbortController();
    const aborted = fetchWithJupiterKey(url, { signal: controller.signal });
    controller.abort();
    await expect(aborted).rejects.toMatchObject({ name: "AbortError" });
    expect(mock).toHaveBeenCalledTimes(5);
  });

  it("shares only identical public reads and releases the key after a failure", async () => {
    const mock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(null, { status: 400 }));
    const load = (amountRaw = "111111") => fetchJupiterDirectSwapQuote({
      inputMint: USDC_MINT, outputMint: SOL_MINT, inputDecimals: 6, outputDecimals: 9, amountRaw, slippageBps: 50,
    });
    const results = await Promise.all([load(), load(), load("222222")]);
    expect(mock).toHaveBeenCalledTimes(2);
    expect(results.every(r => r.quote.verdict === "Quote unavailable")).toBe(true);
    await load();
    expect(mock).toHaveBeenCalledTimes(3);
  });
});
