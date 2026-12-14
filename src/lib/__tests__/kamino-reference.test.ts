import { afterEach, expect, it, vi } from "vitest";
import { Reserve } from "@kamino-finance/klend-sdk/dist/@codegen/klend/accounts/Reserve";
import { StakePoolLayout } from "@solana/spl-stake-pool";
import { PublicKey } from "@solana/web3.js";
import { kaminoReference, reservePair } from "../market-risk/kamino-reference";
import { JITOSOL_MINT, PROTOCOL_PROGRAM_IDS } from "../protocol-simulate";
import { JITO_STAKE_POOL_ADDRESS, KAMINO_MAIN_MARKET_ADDRESS } from "../protocol-tx/rpc";
import { USDC_MINT, SOL_MINT, TOKEN_PROGRAM_ID } from "../solana-onchain";

const collateral = { reserve: "EVbyPKrHG6WBfm4dLxLMJpUDY43cCAcHSpV3KYjKsktW",
  liquidityTokenMint: JITOSOL_MINT, maxLtv: "0.65", borrowApy: "0.01" };
const debt = { reserve: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
  liquidityTokenMint: USDC_MINT, maxLtv: "0.80", borrowApy: "0.043" };

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

function reserve(mint: string, term = 0, status = 0, maturity = 0) {
  const raw = Buffer.alloc(Reserve.layout.span);
  const decoded = Reserve.layout.decode(raw);
  decoded.config.debtTermSeconds.iaddn(term);
  decoded.config.debtMaturityTimestamp.iaddn(maturity);
  const fields = { ...decoded, lendingMarket: KAMINO_MAIN_MARKET_ADDRESS,
    liquidity: { ...decoded.liquidity, mintPubkey: mint },
    config: { ...decoded.config, status, loanToValuePct: 65, liquidationThresholdPct: 72 } };
  Reserve.layout.encode(fields, raw);
  return { owner: PROTOCOL_PROGRAM_IDS.kamino.programId,
    data: [Buffer.concat([Reserve.discriminator, raw]).toString("base64"), "base64"] };
}
function stake() {
  const bytes = Buffer.alloc(620);
  const data = StakePoolLayout.decode(bytes);
  data.accountType = 1;
  data.poolMint = new PublicKey(JITOSOL_MINT);
  data.tokenProgramId = new PublicKey(TOKEN_PROGRAM_ID);
  data.totalLamports.iaddn(125);
  data.poolTokenSupply.iaddn(100);
  data.lastUpdateEpoch.iaddn(15);
  StakePoolLayout.encode(data, bytes);
  return { owner: PROTOCOL_PROGRAM_IDS.jito.programId, data: [bytes.toString("base64"), "base64"] };
}

it("rejects duplicate or mismatched reserve pairs before any RPC reads", () => {
  expect(reservePair([debt, collateral, collateral], "jitoSOL")).toBeNull();
  expect(reservePair([debt, collateral], "SOL")).toBeNull();
  expect(reservePair([{ ...debt, borrowApy: null }, collateral], "jitoSOL")).toBeNull();
});

it("matches the Kamino account pair and optional Jito backing at a shared slot, preserving partial failures", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const accounts = [reserve(JITOSOL_MINT), reserve(USDC_MINT), stake()];
  const upstream = vi.fn(async (url: string, init: RequestInit) => {
    if (!init.body && url.startsWith("https://api.kamino.finance/")) return Response.json([collateral, debt]);
    return Response.json({ result: { context: { slot: 4711 }, value: accounts } });
  });
  vi.stubGlobal("fetch", upstream);
  const [first, second] = await Promise.all([kaminoReference("jitoSOL"), kaminoReference("jitoSOL")]);
  expect(upstream).toHaveBeenCalledTimes(2);
  const body = JSON.parse(String(upstream.mock.calls[1][1].body));
  expect(body.method).toEqual("getMultipleAccounts");
  expect(body.params[0]).toEqual([collateral.reserve, debt.reserve, JITO_STAKE_POOL_ADDRESS]);
  expect(first).toEqual(second);
  expect(first.borrowApyPct).toBeCloseTo(4.3);
  expect(first).toMatchObject({ maxLtvPct: 65, rpc: { thresholdPct: 72, slot: 4711,
    stake: { solPerToken: "1.250000000", epoch: "15" } } });
  vi.setSystemTime(Date.now() + 61_000);
  accounts[2].owner = TOKEN_PROGRAM_ID;
  expect((await kaminoReference("jitoSOL")).rpc).toMatchObject({ stake: null, thresholdPct: 72 });
  vi.setSystemTime(Date.now() + 61_000);
  accounts[0] = reserve(SOL_MINT);
  expect((await kaminoReference("jitoSOL")).rpc).toBeNull();
});

it("pairs the live floating USDC APY with the correct slot, rejects ambiguity and retries after failure", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2031, 0, 2));
  const usdc = ["5xXxt9uVHrcT5b1KveAT5ZWgk2f74aDjnLEDDEeAxgpN", "6pazpY4icuXZ5sb2jMWAqdG4TtbUoY1SJ45237Fjht9h",
    "AWnKJ9dsiHcoDCThxE5E93ikDTAXkApoNwrKM2tp9KFJ", "D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59"];
  const metrics = usdc.map((address, i) => ({ ...debt, reserve: address, borrowApy: i === 3 ? "0.11991" : "0.1" }));
  const accounts = [reserve(JITOSOL_MINT), reserve(USDC_MINT), reserve(USDC_MINT, 0, 2),
    reserve(USDC_MINT, 0, 0, 1000), reserve(USDC_MINT), stake()];
  const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
    if (!init.body) return Response.json([...metrics, collateral]);
    const keys = JSON.parse(String(init.body)).params[0];
    expect(keys).toEqual([collateral.reserve, ...usdc, JITO_STAKE_POOL_ADDRESS]);
    return Response.json({ result: { context: { slot: 480831969 }, value: accounts } });
  });
  vi.stubGlobal("fetch", fetcher);
  await expect(kaminoReference("jitoSOL")).rejects.toThrow("No verified");
  accounts[1] = reserve(USDC_MINT, 2592000);
  const good = await kaminoReference("jitoSOL");
  expect(good.debtReserve).toEqual(usdc[3]);
  expect(good.borrowApyPct).toBeCloseTo(11.991);
  expect(good.rpc?.slot).toEqual(480831969);
  vi.setSystemTime(Date.now() + 61_000);
  accounts[1].owner = TOKEN_PROGRAM_ID;
  await expect(kaminoReference("jitoSOL")).rejects.toThrow("No verified");
});
