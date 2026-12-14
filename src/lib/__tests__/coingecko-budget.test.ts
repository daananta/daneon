import { afterEach, describe, expect, it, vi } from "vitest";
import { CoinGeckoBudget, fetchWithCoinGeckoBudget, spendableCredits } from "@/lib/coingecko-budget";
import { fetchJsonWithFallback } from "@/lib/coingecko";

const balance = (left: number) => ({
  monthly_call_credit: 500_000,
  current_total_monthly_calls: 500_000 - left,
  current_remaining_monthly_calls: left,
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("CoinGecko monthly reserve", () => {
  it("reserves 30% of total credits plus headroom and never treats a key limit as an account balance", () => {
    expect(spendableCredits(balance(492_617))).toBe(341_617);
    expect(spendableCredits(balance(150_000))).toBe(0);
    expect(spendableCredits({ ...balance(490_000), current_total_monthly_calls: 355_000 })).toBe(0);
    expect(spendableCredits({ ...balance(490_000), api_key_monthly_call_credit: 500, api_key_current_total_monthly_calls: 499 })).toBe(1);
    expect(() => spendableCredits({ ...balance(490_000), monthly_call_credit: null })).toThrow();
    expect(() => spendableCredits(balance(Number.NaN))).toThrow();
  });

  it("serializes simultaneous reservations and includes the usage request itself", async () => {
    const read = vi.fn(async () => balance(151_003));
    const budget = new CoinGeckoBudget(read);
    const results = await Promise.all(Array.from({ length: 20 }, () => budget.reserveRequest()));
    expect(results.filter(Boolean)).toHaveLength(2);
    expect(await budget.canStream()).toBe(false);
    expect(await budget.reserveRequest()).toBe(false);
    expect(read).toHaveBeenCalledOnce();
  });

  it("shares the monthly balance across sockets and REST, never refunds late reports, and resets next month", async () => {
    vi.useFakeTimers().setSystemTime(new Date("2026-12-12T12:00:00Z"));
    const read = vi.fn(async () => balance(151_005));
    const budget = new CoinGeckoBudget(read);
    expect(await budget.canStream()).toBe(true);
    for (let i = 0; i < 10; i++) expect(budget.recordFrame()).toBe(true);
    expect(await budget.reserveRequest()).toBe(true);
    vi.advanceTimersByTime(301_000);
    expect(await budget.reserveRequest()).toBe(true);
    expect(await budget.reserveRequest()).toBe(false);
    expect(read).toHaveBeenCalledTimes(2);
    vi.setSystemTime(new Date("2027-01-01T00:00:10Z"));
    expect(await budget.canStream()).toBe(true);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("rechecks account use on a burst even while the time-based sample is fresh", async () => {
    const read = vi.fn().mockResolvedValueOnce(balance(400_000)).mockResolvedValueOnce(balance(150_000));
    const budget = new CoinGeckoBudget(read);
    for (let n = 0; n < 250; n++) expect(await budget.reserveRequest()).toBe(true);
    expect(await budget.canStream()).toBe(false);
    expect(await budget.reserveRequest()).toBe(false);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("shares one recovery probe after 15 minutes and restores a mid-month billing reset", async () => {
    vi.useFakeTimers().setSystemTime(new Date("2026-12-12T12:00:00Z"));
    const read = vi.fn().mockResolvedValueOnce(balance(151_002)).mockResolvedValue(balance(490_000));
    const budget = new CoinGeckoBudget(read);
    expect(await budget.reserveRequest()).toBe(true);
    vi.advanceTimersByTime(15 * 60_000 - 1);
    expect(await budget.canStream()).toBe(false);
    expect(await budget.reserveRequest()).toBe(false);
    expect(read).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1);
    expect(await Promise.all([budget.canStream(), budget.reserveRequest(), budget.reserveRequest()]))
      .toEqual([true, true, true]);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("keeps a depleted balance on flat, lagging or failed probes and recovers on a plan upgrade", async () => {
    vi.useFakeTimers().setSystemTime(new Date("2026-12-12T12:00:00Z"));
    const read = vi.fn()
      .mockResolvedValueOnce(balance(151_002))
      .mockResolvedValueOnce(balance(151_002))
      .mockRejectedValueOnce(new Error("usage timeout"))
      .mockResolvedValueOnce({ ...balance(151_002), current_remaining_monthly_calls: 400_000 })
      .mockResolvedValueOnce({ ...balance(151_002), monthly_call_credit: 600_000, current_remaining_monthly_calls: 251_002 });
    const budget = new CoinGeckoBudget(read);
    expect(await budget.canStream()).toBe(true);
    expect(budget.recordFrame()).toBe(false);
    for (let n = 1; n <= 4; n++) {
      vi.advanceTimersByTime(15 * 60_000 - 1);
      expect(await budget.reserveRequest()).toBe(false);
      expect(read).toHaveBeenCalledTimes(n);
      vi.advanceTimersByTime(1);
      expect(await budget.reserveRequest()).toBe(n === 4);
    }
    expect(read).toHaveBeenCalledTimes(5);
  });

  it("never refunds burst reservations on a late report with slightly increased usage", async () => {
    vi.useFakeTimers().setSystemTime(new Date("2026-12-12T12:00:00Z"));
    const read = vi.fn().mockResolvedValueOnce(balance(151_254)).mockResolvedValue(balance(151_253));
    const budget = new CoinGeckoBudget(read);
    for (let i = 0; i < 250; i++) expect(await budget.reserveRequest()).toBe(true);
    expect(await budget.reserveRequest()).toBe(true);
    expect(await budget.reserveRequest()).toBe(true);
    expect(await budget.reserveRequest()).toBe(false);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("rejects unverifiable quotas, backs off, then stops an existing feed if other consumers deplete the balance", async () => {
    vi.useFakeTimers();
    const read = vi.fn().mockRejectedValueOnce(new Error("Timeout")).mockResolvedValueOnce(balance(450_000))
      .mockResolvedValue(balance(149_000));
    const budget = new CoinGeckoBudget(read);
    expect(await budget.canStream()).toBe(false);
    expect(await budget.reserveRequest()).toBe(false);
    expect(read).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(60_001);
    expect(await budget.canStream()).toBe(true);
    vi.advanceTimersByTime(301_000);
    expect(await budget.canStream()).toBe(false);
    expect(budget.recordFrame()).toBe(false);
    expect(await budget.reserveRequest()).toBe(false);
  });

  it("applies the UTC daily frame cap independently, without disabling REST", async () => {
    vi.useFakeTimers().setSystemTime(new Date("2026-12-12T23:59:59Z"));
    const read = vi.fn(async () => balance(492_617));
    expect(await new CoinGeckoBudget(read, 0).canStream()).toBe(false);
    expect(read).not.toHaveBeenCalled();
    const budget = new CoinGeckoBudget(read, 1);
    expect(await budget.canStream()).toBe(true);
    for (let i = 1; i < 10; i++) expect(budget.recordFrame()).toBe(true);
    expect(budget.recordFrame()).toBe(false);
    expect(await budget.canStream()).toBe(false);
    expect(await budget.reserveRequest()).toBe(true);
    vi.advanceTimersByTime(2000);
    expect(await budget.canStream()).toBe(true);
  });

  it("falls back to public data without credentials and rejects Pro-only paths at the floor", async () => {
    vi.stubEnv("COINGECKO_API_TIER", "pro");
    vi.stubEnv("COINGECKO_API_KEY", "test-key");
    const request = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/key")) return Response.json(balance(150_000));
      expect(new Headers(init?.headers).has("x-cg-pro-api-key")).toBe(false);
      return Response.json({ data: [] });
    });
    vi.stubGlobal("fetch", request);
    await expect(fetchWithCoinGeckoBudget("https://elsewhere.invalid", {
      headers: { "x-cg-pro-api-key": "test-key" },
    })).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
    expect((await fetchJsonWithFallback("/pools")).source).toBe("geckoterminal-public");
    await expect(fetchJsonWithFallback("/private", null)).rejects.toThrow();
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      "https://pro-api.coingecko.com/api/v3/key", "https://api.geckoterminal.com/api/v2/pools",
    ]);
  });
});
