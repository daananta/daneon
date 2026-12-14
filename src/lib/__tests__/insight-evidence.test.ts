import { expect, it } from "vitest";
import { parseToken2022Extensions } from "../solana-onchain";
import { mintReview } from "../market-risk/exit-review";
import { holderShare, tokenQuality, type DataRead } from "../market-risk/observations";
import { dailyWindow, DAY_SEC, touchCount } from "../market-risk/threshold-history";
import { pool } from "./fixtures/punch-order-sizes.json";

const id = { address: pool.address, base: pool.baseMint, quote: pool.quoteMint };
const through = Date.parse("2026-12-12T00:00:00Z") / 1000;
const now = through * 1000 + 3600_000;
const read = (json: unknown): DataRead => ({ observedAt: now, source: "coingecko-pro", json });
const frame = (rows: number[][]) => read({
  meta: { base: { address: id.base }, quote: { address: id.quote } },
  data: { attributes: { ohlcv_list: rows } },
});
const row = (day: number, close = 100) => [through - day * DAY_SEC, 100, 110, 90, close, 1];

it("excludes the open day, keeps a return denominator and counts each wick once", () => {
  const rows = Array.from({ length: 92 }, (_, i) => row(i, i % 2 ? 100 : 110));
  rows[0][2] = 150;
  rows[1][3] = 70;
  const window = dailyWindow(frame(rows), id)!;
  expect(window.bars).toHaveLength(90);
  expect(window.pairs).toBe(90);
  expect(window.sigma).toBeCloseTo(Math.log(1.1) * Math.sqrt(365 * 90 / 89) * 100, 8);
  expect(touchCount(window.bars, 70, "down")).toBe(1);
  expect(touchCount(window.bars, 110, "up")).toBe(90);
  expect(touchCount(window.bars, 111, "up")).toBe(0);
  expect(touchCount([], 1, "down")).toBeNull();
  expect(dailyWindow(frame(rows), { ...id, base: id.quote })).toBeNull();
  expect(dailyWindow(frame([row(1), ...rows]), id)).toBeNull();
  expect(dailyWindow(frame([row(-1), ...rows]), id)).toBeNull();
  expect(dailyWindow(frame([row(1, 120)]), id)).toBeNull();
  expect(dailyWindow(frame(rows.slice(2)), id)).toBeNull();
});

it("does not count a gap as a daily return or annualize a handful of prices", () => {
  const window = dailyWindow(frame([row(1), row(2), row(4), row(5)]), id);
  expect(window).toMatchObject({ sigma: null, pairs: 2 });
  expect(window?.bars).toHaveLength(4);
  expect(dailyWindow(frame(Array.from({ length: 15 }, (_, i) => row(i+1))), id)?.sigma).toBe(0);
});

it("requires all three distribution buckets and the matching mint", () => {
  const data = (buckets: object) => read({ data: { attributes: {
    address: id.base, holders: { distribution_percentage: buckets, last_updated: new Date(now).toISOString() },
    gt_score: "46.8", is_honeypot: false,
  } } });
  const full = data({ top_10: "35.2", "11_20": 10, "21_40": "11.5" });
  expect(holderShare(full, id.base)).toMatchObject({ top40: 56.7 });
  expect(tokenQuality(full, id.base)).toMatchObject({ score: 46.8, honeypot: false });
  expect(tokenQuality(full, id.quote)).toBeNull();
  for (const [value, expected] of [["unknown", null], ["yes", true], ["no", false]] as const) {
    const attr = { address: id.base, gt_score: "72.7478", is_honeypot: value };
    expect(tokenQuality(read({ data: { attributes: attr } }), id.base))
      .toMatchObject({ score: 72.7478, honeypot: expected });
  }
  expect(holderShare(full, id.quote)).toBeNull();
  expect(holderShare(data({ top_10: 70, "11_20": 10 }), id.base)?.top40).toBeUndefined();
  expect(holderShare(data({ top_10: 70, "11_20": 25, "21_40": 10 }), id.base)?.top40).toBeUndefined();
});

it("reports configured token restrictions without reusing old or failed RPC data", () => {
  const reading = {
    ok: true, rpcStatus: "ok", mint: id.base, fetchedAt: new Date(now).toISOString(), isInitialized: true,
    tokenProgram: "token-2022", freezeAuthority: id.quote, mintAuthority: null, slot: 123,
    extensions: parseToken2022Extensions([
      { extension: "transferFeeConfig", state: { newerTransferFee: { transferFeeBasisPoints: 120 } } },
      { extension: "transferHook", state: { programId: id.quote } },
      { extension: "defaultAccountState", state: { state: "frozen" } },
    ]),
  } as const;
  expect(mintReview(id.base, reading, now)).toMatchObject({ slot: 123, flags:
    expect.arrayContaining(["Freeze authority", "Default frozen", "TransferHook", "TransferFee 120 bps"]) });
  expect(mintReview(id.quote, reading, now)).toBeNull();
  expect(mintReview(id.base, reading, now + 120_000)).toBeNull();
  expect(mintReview(id.base, { ...reading, rpcStatus: "error" }, now)).toBeNull();
});
