import { EventEmitter } from "node:events";
import { NextRequest } from "next/server";
import WebSocket from "ws";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, HEAD } from "@/app/api/terminal/candles/live/route";
import { observeChart, watchCandles } from "@/components/terminal/chart/usePoolCandles";
import { CandleHub } from "@/lib/live-candles/hub";
import { changedTail, mergeHistory, mergeLiveBar, parsePoolBar, type CandleEvent } from "@/lib/live-candles/series";
import type { TerminalCandle } from "@/terminal/types";

const pool = "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE";
const other = "So11111111111111111111111111111111111111112";
const t = Date.parse("2026-12-12T13:15:00Z") / 1000;
const bar = { time: t, open: 57, high: 59, low: 56, close: 58, volume: 456 };
const msg = { ch: "G3", n: "solana", pa: pool, i: "1m", to: "base",
  t, o: 57, h: 59, l: 56, c: 58, v: 456 };
const identifier = JSON.stringify({ channel: "OnchainOHLCV" });
const url = "http://localhost/api/terminal/candles/live?pool=" + pool + "&tf=1m";

beforeEach(() => { vi.useFakeTimers().setSystemTime(t * 1000); });
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("USD pool candles", () => {
  it("accepts only plausible, aligned, recent, complete base-token G3 observations for the selected scope", () => {
    expect(parsePoolBar(msg, pool, "1m", Date.now())).toEqual(bar);
    for (const bad of [
      { ch: "G2" }, { n: "eth" }, { pa: other }, { to: "quote" }, { i: "5m" },
      { t: t + 60 }, { t: t - 120 }, { t: t - 1 }, { t: t * 1000 },
      { c: null }, { h: 57.99 }, { o: 0 }, { l: 58 }, { c: Infinity }, { v: -1 }, { v: null },
    ]) expect(parsePoolBar({ ...msg, ...bad }, pool, "1m", Date.now())).toBeNull();
  });

  it("replaces cumulative volume, drops late/duplicate updates and never fabricates missing minutes", () => {
    const history = [bar];
    expect(mergeLiveBar(history, bar)).toBe(history);
    expect(mergeLiveBar(history, { ...bar, volume: 0 })).toBe(history);
    expect(mergeLiveBar(history, { ...bar, time: t - 60 })).toBe(history);
    const update = mergeLiveBar(history, { ...bar, volume: 501, close: 57.3 });
    expect(update).toHaveLength(1);
    expect(update[0]).toMatchObject({ volume: 501, close: 57.3 });
    const later = mergeLiveBar(update, { ...bar, time: t + 180 });
    expect(later.map(b => b.time)).toEqual([t, t + 180]);
    expect(changedTail(update, later)).toBe(true);
    expect(changedTail(later, [{ ...later[0], close: 2 }, later[1]])).toBe(false);
  });

  it("keeps pagination and a newer live tail on delayed REST, then corrects closed bars from fresh history", () => {
    const prev = [{ ...bar, time: t - 60 }, bar, { ...bar, time: t + 60 }];
    expect(mergeHistory(prev, [{ ...bar, volume: 100 }], true, false)).toEqual(prev);
    expect(mergeHistory(prev, [bar], true, true)).toBe(prev);
    expect(mergeHistory(prev, [], true, false)).toBe(prev);
    const corrected = { ...bar, close: 57.9, volume: 490 };
    expect(mergeHistory(prev, [corrected, { ...prev[2], volume: 200 }], true, false))
      .toEqual([prev[0], corrected, prev[2]]);
  });
});

class Socket extends EventEmitter {
  readyState: number = WebSocket.OPEN;
  send = vi.fn();
  terminate = vi.fn();
  receive(data: unknown) { this.emit("message", Buffer.from(JSON.stringify(data))); }
  subscribe() {
    this.receive({ type: "welcome" });
    this.receive({ type: "confirm_subscription", identifier });
    this.receive({ code: 2000 });
  }
}

function setup(allowed = true) {
  const budget = { canStream: vi.fn(async () => allowed), recordFrame: vi.fn(() => true) };
  const socket = new Socket();
  const dial = vi.fn(() => socket as unknown as WebSocket);
  const hub = new CandleHub(budget, dial);
  return { hub, socket, budget, dial };
}

describe("CoinGecko shared subscription", () => {
  it.each(["welcome", "confirm"] as const)("handles a closed socket at %s without sending", async phase => {
    const { hub, socket } = setup();
    const viewer = vi.fn();
    hub.watch(pool, "1m", "a", viewer);
    await vi.advanceTimersByTimeAsync(0);
    if (phase === "confirm") socket.receive({ type: "welcome" });
    socket.readyState = WebSocket.CLOSED;
    expect(() => socket.receive(phase === "welcome" ? { type: "welcome" } :
      { type: "confirm_subscription", identifier })).not.toThrow();
    expect(socket.send).toHaveBeenCalledTimes(phase === "welcome" ? 0 : 1);
    expect(viewer).toHaveBeenCalledExactlyOnceWith({ type: "snapshot", reason: "unavailable" });
    expect(socket.terminate).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["throw", "callback"] as const)("drains once on a send failure via %s", async failure => {
    const { hub, socket } = setup();
    const viewer = vi.fn();
    hub.watch(pool, "1m", "a", viewer);
    await vi.advanceTimersByTimeAsync(0);
    socket.send.mockImplementationOnce((_, done) => {
      if (failure === "throw") throw new Error("already closed");
      setTimeout(() => done(new Error("write failed")), 1);
    });
    socket.receive({ type: "welcome" });
    await vi.advanceTimersByTimeAsync(1);
    socket.emit("close");
    expect(viewer).toHaveBeenCalledExactlyOnceWith({ type: "snapshot", reason: "unavailable" });
    expect(socket.terminate).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("closes on a rejected heartbeat and ignores a late budget denial from a disposed feed", async () => {
    const { hub, socket, budget } = setup();
    const viewer = vi.fn();
    hub.watch(pool, "1m", "a", viewer);
    await vi.advanceTimersByTimeAsync(0);
    socket.subscribe();
    budget.canStream.mockRejectedValueOnce(new Error("probe failed"));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(viewer).toHaveBeenLastCalledWith({ type: "snapshot", reason: "unavailable" });
    expect(vi.getTimerCount()).toBe(0);

    let resolve!: (allowed: boolean) => void;
    budget.canStream.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    const leave = hub.watch(pool, "1m", "b", viewer);
    leave();
    const otherViewer = vi.fn();
    const stop = hub.watch(other, "1m", "c", otherViewer);
    resolve(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(otherViewer).not.toHaveBeenCalled();
    stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ignores a heartbeat denial after the last viewer left and a new feed started", async () => {
    const { hub, socket, budget, dial } = setup();
    const leave = hub.watch(pool, "1m", "a", vi.fn());
    await vi.advanceTimersByTimeAsync(0);
    socket.subscribe();
    const probe = Promise.withResolvers<boolean>();
    budget.canStream.mockReturnValueOnce(probe.promise);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(budget.canStream).toHaveBeenCalledTimes(2);
    leave();
    const next = new Socket();
    dial.mockReturnValueOnce(next as unknown as WebSocket);
    const viewer = vi.fn();
    const stop = hub.watch(pool, "1m", "a", viewer);
    await vi.advanceTimersByTimeAsync(0);
    next.subscribe();
    probe.resolve(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(viewer).toHaveBeenCalledExactlyOnceWith({ type: "subscribed" });
    expect(next.terminate).not.toHaveBeenCalled();
    stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("snapshots all viewers before a re-entrant shutdown and releases sockets and timers once", async () => {
    const first = new Socket(), second = new Socket();
    const dial = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second);
    const hub = new CandleHub({ canStream: async () => true, recordFrame: () => true }, dial);
    const a = vi.fn(() => { leaveB(); leaveC(); throw new Error("client left"); });
    const b = vi.fn(), c = vi.fn();
    hub.watch(pool, "1m", "one", a);
    const leaveB = hub.watch(pool, "1m", "one", b);
    const leaveC = hub.watch(other, "5m", "two", c);
    await vi.advanceTimersByTimeAsync(0);
    hub.shutdown();
    hub.shutdown();
    for (const viewer of [a, b, c]) {
      expect(viewer).toHaveBeenCalledExactlyOnceWith({ type: "snapshot", reason: "unavailable" });
    }
    for (const socket of [first, second]) expect(socket.terminate).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("uses one connection for two viewers, throttles bursts, and releases immediately on the last unsubscribe", async () => {
    const { hub, socket, budget, dial } = setup();
    const a = vi.fn(), b = vi.fn();
    const stopA = hub.watch(pool, "1m", "one", a);
    const stopB = hub.watch(pool, "1m", "two", b);
    await vi.advanceTimersByTimeAsync(0);
    expect(dial).toHaveBeenCalledOnce();
    socket.subscribe();
    expect(JSON.parse(JSON.parse(socket.send.mock.calls[1][0]).data)).toEqual({
      "network_id:pool_addresses": ["solana:" + pool], interval: "1m", token: "base", action: "set_pools",
    });
    socket.receive(msg);
    socket.receive({ ...msg, c: 57.6, v: 600 });
    socket.receive({ ...msg, pa: other });
    expect(budget.recordFrame).toHaveBeenCalledTimes(6);
    expect(a).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(a).toHaveBeenCalledTimes(2);
    expect(a.mock.calls).toEqual(b.mock.calls);
    expect(a).toHaveBeenLastCalledWith({ type: "candles", pool, tf: "1m", bars: [{ ...bar, close: 57.6, volume: 600 }] });
    stopA(); stopA();
    expect(socket.terminate).not.toHaveBeenCalled();
    stopB();
    expect(socket.terminate).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("retains both buckets when a flush straddles the close and discards data after the frame cap", async () => {
    vi.setSystemTime((t + 59.5) * 1000);
    const { hub, socket, budget } = setup();
    const viewer = vi.fn();
    hub.watch(pool, "1m", "a", viewer);
    await vi.advanceTimersByTimeAsync(0);
    socket.subscribe();
    socket.receive(msg);
    await vi.advanceTimersByTimeAsync(600);
    socket.receive({ ...msg, t: t + 60, v: 5 });
    await vi.advanceTimersByTimeAsync(400);
    expect(viewer.mock.lastCall?.[0].bars.map((b: TerminalCandle) => b.volume)).toEqual([456, 5]);
    budget.recordFrame.mockReturnValue(false);
    socket.receive(msg);
    expect(viewer).toHaveBeenLastCalledWith({ type: "snapshot", reason: "budget" });
    expect(socket.terminate).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not dial without a viewer or allowance and bounds concurrent subscriptions", async () => {
    const { hub, dial } = setup(false);
    const viewer = vi.fn();
    hub.watch(pool, "1m", "a", viewer);
    await vi.advanceTimersByTimeAsync(0);
    expect(viewer).toHaveBeenCalledWith({ type: "snapshot", reason: "budget" });
    expect(dial).not.toHaveBeenCalled();
    const second = setup();
    const leaves = (["1m", "5m", "15m", "1d"] as const).map(tf => second.hub.watch(pool, tf, "a", viewer));
    second.hub.watch(other, "1m", "a", viewer);
    expect(viewer).toHaveBeenLastCalledWith({ type: "snapshot", reason: "capacity" });
    leaves.forEach(leave => leave());
    await vi.advanceTimersByTimeAsync(0);
    expect(second.dial).not.toHaveBeenCalled();
  });

  it("cuts off all open pools together when the last metered frame arrives", async () => {
    const first = new Socket(), second = new Socket();
    const budget = { canStream: async () => true, recordFrame: () => false };
    const dial = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second);
    const hub = new CandleHub(budget, dial);
    const a = vi.fn(), b = vi.fn();
    hub.watch(pool, "1m", "aa", a);
    hub.watch(other, "5m", "bb", b);
    await vi.advanceTimersByTimeAsync(0);
    first.receive({ type: "welcome" });
    for (const viewer of [a, b]) expect(viewer).toHaveBeenCalledWith({ type: "snapshot", reason: "budget" });
    for (const socket of [first, second]) expect(socket.terminate).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("closes a lost upstream connection and falls back when account headroom disappears", async () => {
    for (const event of ["error", "close", "budget", "handshake"]) {
      const { hub, socket, budget } = setup();
      const listener = vi.fn();
      hub.watch(pool, "1m", "a", listener);
      await vi.advanceTimersByTimeAsync(0);
      if (event !== "handshake") socket.subscribe();
      if (event === "budget") budget.canStream.mockResolvedValue(false);
      else if (event !== "handshake") socket.emit(event);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(listener).toHaveBeenLastCalledWith({ type: "snapshot", reason: event === "budget" ? "budget" : "unavailable" });
      expect(socket.terminate).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    }
  });
});

describe("transport boundaries", () => {
  it("requires both a visible tab and an on-screen chart, including after a page cache restore", () => {
    const page = Object.assign(new EventTarget(), { hidden: false });
    const browser = new EventTarget();
    vi.stubGlobal("document", page);
    vi.stubGlobal("window", browser);
    const disconnect = vi.fn();
    let intersect!: (entries: Partial<IntersectionObserverEntry>[]) => void;
    vi.stubGlobal("IntersectionObserver", class {
      constructor(callback: typeof intersect) { intersect = callback; }
      observe() {}
      disconnect = disconnect;
    });
    const visible = vi.fn();
    const stop = observeChart({} as HTMLElement, visible);
    intersect([{ isIntersecting: true, intersectionRatio: 1 }]);
    page.hidden = true;
    page.dispatchEvent(new Event("visibilitychange"));
    page.hidden = false;
    page.dispatchEvent(new Event("visibilitychange"));
    intersect([{ isIntersecting: false, intersectionRatio: 0 }]);
    browser.dispatchEvent(new Event("pagehide"));
    intersect([{ isIntersecting: true, intersectionRatio: 1 }]);
    browser.dispatchEvent(new Event("pageshow"));
    stop();
    browser.dispatchEvent(new Event("pagehide"));
    expect(visible.mock.calls.flat()).toEqual([true, false, true, false, false, false, true]);
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it("rejects foreign origins, invalid scopes and HEAD and avoids paid connections for public mode", async () => {
    vi.stubEnv("COINGECKO_API_TIER", "public");
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    expect(HEAD().status).toBe(405);
    expect(GET(new NextRequest(url.replace(pool, "x"))).status).toBe(400);
    expect(GET(new NextRequest(url.replace("1m", "1s"))).status).toBe(400);
    expect(GET(new NextRequest(url, { headers: { "sec-fetch-site": "cross-site" } })).status).toBe(403);
    const response = GET(new NextRequest(url));
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.text()).toContain('"reason":"disabled"');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("releases the SSE reader on cancellation or disconnect even with a quiet pool", async () => {
    vi.stubEnv("COINGECKO_API_TIER", "pro");
    vi.stubEnv("COINGECKO_API_KEY", "test");
    const leave = vi.fn();
    vi.spyOn(CandleHub.prototype, "watch").mockReturnValue(leave);
    const controller = new AbortController();
    const res = GET(new NextRequest(url, { signal: controller.signal }));
    controller.abort();
    expect(await res.text()).toContain("connected");
    expect(leave).toHaveBeenCalledOnce();
    await GET(new NextRequest(url)).body?.cancel();
    expect(leave).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("sends lease-end at five minutes, then ignores late aborts and hub events", async () => {
    vi.stubEnv("COINGECKO_API_TIER", "pro");
    vi.stubEnv("COINGECKO_API_KEY", "test");
    const leave = vi.fn();
    const watch = vi.spyOn(CandleHub.prototype, "watch").mockReturnValue(leave);
    const controller = new AbortController();
    const response = GET(new NextRequest(url, { signal: controller.signal }));
    vi.advanceTimersByTime(299_999);
    expect(leave).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(await response.text()).toBe(': connected\n\ndata: {"type":"lease-end"}\n\n');
    controller.abort();
    watch.mock.calls[0][3]({ type: "heartbeat" });
    expect(leave).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("releases a synchronous watch refusal and a failed enqueue before lease expiry", async () => {
    vi.stubEnv("COINGECKO_API_TIER", "pro");
    vi.stubEnv("COINGECKO_API_KEY", "test");
    const leave = vi.fn();
    const watch = vi.spyOn(CandleHub.prototype, "watch").mockImplementationOnce((_, __, ___, send) => {
      send({ type: "snapshot", reason: "capacity" });
      return leave;
    }).mockReturnValue(leave);
    expect(await GET(new NextRequest(url)).text()).toContain('"reason":"capacity"');
    expect(leave).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);

    const response = GET(new NextRequest(url));
    const closed = () => { throw new TypeError("already closed"); };
    const enqueue = vi.spyOn(ReadableStreamDefaultController.prototype, "enqueue").mockImplementationOnce(closed);
    const close = vi.spyOn(ReadableStreamDefaultController.prototype, "close").mockImplementationOnce(closed);
    expect(() => watch.mock.calls[1][3]({ type: "heartbeat" })).not.toThrow();
    expect(close).toHaveBeenCalledOnce();
    enqueue.mockRestore();
    close.mockRestore();
    expect(vi.getTimerCount()).toBe(0);
    await response.body?.cancel();
    vi.advanceTimersByTime(300_000);
    expect(leave).toHaveBeenCalledTimes(2);
  });

  function mockFeeds() {
    const feeds: Feed[] = [];
    class Feed {
      onmessage?: (event: { data: string }) => void;
      onerror?: () => void;
      close = vi.fn();
      constructor() { feeds.push(this); }
      send(event: CandleEvent) { this.onmessage?.({ data: JSON.stringify(event) }); }
    }
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("EventSource", Feed);
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    return feeds;
  }

  it("renews a lease with jitter without flashing unavailable or reconnecting twice", () => {
    const feeds = mockFeeds();
    const status = vi.fn();
    const stop = watchCandles(pool, "1m", status, vi.fn());
    feeds[0].send({ type: "subscribed" });
    feeds[0].send({ type: "lease-end" });
    feeds[0].onerror?.();
    expect(feeds[0].close).toHaveBeenCalledOnce();
    expect(status).toHaveBeenCalledExactlyOnceWith("waiting");
    vi.advanceTimersByTime(874);
    expect(feeds).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(feeds).toHaveLength(2);
    stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["heartbeat", "subscribed"] as const)("resets jittered retry on %s and respects fixed waits", type => {
    const feeds = mockFeeds();
    const stop = watchCandles(pool, "1m", vi.fn(), vi.fn());
    vi.mocked(Math.random).mockReturnValueOnce(0);
    feeds[0].onerror?.();
    vi.advanceTimersByTime(1_499);
    expect(feeds).toHaveLength(1);
    vi.advanceTimersByTime(1);
    feeds[1].onerror?.();
    vi.advanceTimersByTime(4_000);
    feeds[2].send({ type });
    feeds[2].send({ type: "snapshot", reason: "budget" });
    vi.advanceTimersByTime(299_999);
    expect(feeds).toHaveLength(3);
    vi.advanceTimersByTime(1);
    feeds[3].send({ type: "snapshot", reason: "capacity" });
    vi.advanceTimersByTime(60_000);
    feeds[4].onerror?.();
    vi.advanceTimersByTime(1_999);
    expect(feeds).toHaveLength(5);
    vi.advanceTimersByTime(1);
    expect(feeds).toHaveLength(6);
    stop();
  });

  it("drops an old connection's callbacks, backs off and returns to snapshots on a quiet or broken stream", async () => {
    const feeds = mockFeeds();
    const change = vi.fn(), update = vi.fn();
    const stop = watchCandles(pool, "1m", change, update);
    feeds[0].send({ type: "candles", pool, tf: "1m", bars: [bar] });
    expect(update).toHaveBeenCalledWith([bar]);
    expect(change).toHaveBeenLastCalledWith("live");
    await vi.advanceTimersByTimeAsync(15_000);
    expect(change).toHaveBeenLastCalledWith("waiting");
    feeds[0].onerror?.();
    expect(feeds[0].close).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(2000);
    expect(feeds).toHaveLength(2);
    feeds[0].send({ type: "candles", pool, tf: "1m", bars: [bar] });
    feeds[1].send({ type: "candles", pool: other, tf: "1m", bars: [bar] });
    expect(update).toHaveBeenCalledOnce();
    expect(change).toHaveBeenLastCalledWith("unavailable");
    stop();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(feeds).toHaveLength(2);
  });
});
