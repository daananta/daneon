import { expect, it } from "vitest";
import { withinCostLimit } from "../order-size-comparison";
import { readPunchReplay } from "../replay/punch";
import capture from "../replay/punch-market.json";
import pools from "../replay/punch-pool-limit.json";
import { readPoolReplay } from "../replay/pool-limit";

it("excludes the only cost fit using an observed sell pool, independent of any reserve estimate", () => {
  const example = readPoolReplay()!;
  expect(example.reserve).toBe(58207.8778);
  expect(example.changePct).toBeCloseTo(-51.92, 2);
  expect(example.rows.map(row => [row.returned, row.costFits, row.tvl])).toEqual([
    ["49702553", true, "over"], ["99355518", false, "over"], ["198252459", false, "over"],
  ]);
  expect(example.rows[0]).toMatchObject({ cost: "0.594894", slot: 480933676 });
  expect(Number(example.rows[0].share)).toBeCloseTo(50 / example.reserve * 100, 6);
  expect(JSON.stringify(example)).not.toContain("routePlan");
});

it("fails closed on a stale or mismatched pool and preserves the unknown second hop", () => {
  const data = structuredClone(pools);
  data.pool.attributes.reserve_in_usd = "100000";
  expect(readPoolReplay(data)?.rows[0].tvl).toBe("unknown"); // exactly at the cap, second hop still unverified
  data.pool.attributes.reserve_in_usd = "99999.9999";
  expect(readPoolReplay(data)?.rows[0].tvl).toBe("over");
  expect(readPoolReplay({ ...data, poolObservedAt: "2026-12-13T08:04:00Z" })).toBeNull();
  data.orders[0].exit.routePlan[0].ammKey = capture.selected.pool.address;
  expect(readPoolReplay(data)).toBeNull();
});

it("matches the recorded exit pool and compares the same 50 USDC twice", () => {
  const example = readPunchReplay()!;
  expect(example).toMatchObject({
    first: { cost: "0.213880", returnedRaw: "49893060", slot: 480594996, route: "PumpSwap → BisonFi" },
    next: { cost: "0.660302", returnedRaw: "49669849", slot: 480595101, route: "Meteora DLMM → BisonFi" },
    seconds: 22, spendRaw: "50000000",
  });
  expect(example.changePct).toBeCloseTo(-54.751488, 6);
  expect([20, 60, 75].map(limit => [example.first, example.next].map(q =>
    withinCostLimit(example.spendRaw, q.returnedRaw, limit)))).toEqual([
    [false, false], [true, false], [true, true],
  ]);
  expect(JSON.stringify(example)).not.toContain("routePlan");
});

it("does not present a mismatched, stale or unsubstantiated exit story", () => {
  const changes = [
    (c: typeof capture) => { c.orders[0].exit.routePlan[0].ammKey = c.routes[0].address; },
    (c: typeof capture) => { c.orders[0].exit.routePlan[0].inputMint = c.selected.pool.quote; },
    (c: typeof capture) => { c.selected.pool.observedAt -= 120_000; },
    (c: typeof capture) => { c.selected.pool.source = "fallback"; },
    (c: typeof capture) => { c.selected.pool.activity.hourly = c.selected.pool.activity.baseline; },
    (c: typeof capture) => { c.orders[0].entry.fetchedAt = "2020-01-01T00:00:00Z"; },
    (c: typeof capture) => { c.orders[0].entry.fetchedAt = c.asOf; },
    (c: typeof capture) => { c.orders[0].entry.outputDecimals = 9; },
    (c: typeof capture) => { c.refreshed.entry.inAmount = "100000000"; },
    (c: typeof capture) => { c.refreshed.entry.contextSlot = 0; },
    (c: typeof capture) => { c.refreshed.exit.routePlan[0].ammKey = c.selected.pool.address; },
    (c: typeof capture) => { c.refreshed.entry.routePlan[1].outputMint = c.selected.pool.base; },
    (c: typeof capture) => { c.refreshed.exit.inAmount = "1"; },
    (c: typeof capture) => { c.refreshed.exit.routePlan[1].ammKey = c.selected.pool.address; },
    (c: typeof capture) => { c.refreshed.exit.fetchedAt = c.orders[0].exit.fetchedAt; },
  ];
  for (const change of changes) {
    const data = structuredClone(capture);
    change(data);
    expect(readPunchReplay(data)).toBeNull();
  }
});

it("requires the whole recorded route to reconcile before applying either filter", () => {
  for (const side of ["entry", "exit"] as const) {
    const data = structuredClone(pools);
    data.orders[1][side].routePlan[1].inAmount = "1";
    expect(readPoolReplay(data)).toBeNull();
  }
  const data = structuredClone(pools);
  data.orders[0].exit.fetchedAt = data.orders[0].entry.fetchedAt.replace("994Z", "900Z");
  expect(readPoolReplay(data)).toBeNull();
});
