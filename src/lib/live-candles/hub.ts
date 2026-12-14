import WebSocket from "ws";
import type { ChartTimeframe, TerminalCandle } from "@/terminal/types";
import { coinGeckoBudget, type CoinGeckoBudget } from "@/lib/coingecko-budget";
import { mergeLiveBar, parsePoolBar, type CandleEvent, type StreamStop } from "./series";

type Send = (event: CandleEvent) => void;
type Budget = Pick<CoinGeckoBudget, "canStream" | "recordFrame">;
type Feed = { viewers: Set<Send>; subscribed: boolean; close: () => void };
const identifier = JSON.stringify({ channel: "OnchainOHLCV" });
const MAX_STREAMS = 4;
const MAX_STREAMS_PER_IP = 2;
const MAX_VIEWERS = 96;
const MAX_PER_IP = 8;

function streamsPerIp() {
  const raw = process.env.LIVE_CANDLES_MAX_STREAMS_PER_IP?.trim();
  const limit = raw && /^\d+$/.test(raw) ? Number(raw) : 0;
  return Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, MAX_STREAMS) : MAX_STREAMS_PER_IP;
}

function connect() {
  const key = process.env.COINGECKO_API_KEY?.trim();
  if (!key) throw new Error("CoinGecko key unavailable");
  return new WebSocket("wss://stream.coingecko.com/v1", {
    headers: { "x-cg-pro-api-key": key },
    followRedirects: false, handshakeTimeout: 6000, maxPayload: 32_768, perMessageDeflate: false,
  });
}

// One upstream subscription per visible Solana pool and timeframe per Node process.
// Only normalized candles and feed status ever leave this module.
export class CandleHub {
  private feeds = new Map<string, Feed>();
  private readonly maxStreamsPerIp = streamsPerIp();
  private clients = new Map<string, Map<string, number>>();
  private viewers = 0;
  private shuttingDown = false;

  constructor(private readonly budget: Budget, private readonly dial = connect) {}

  private stopForBudget() {
    // The allowance is shared. Do not wait for each other pool's next billable response.
    for (const feed of this.feeds.values()) {
      for (const send of feed.viewers) send({ type: "snapshot", reason: "budget" });
    }
  }

  shutdown(): void {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    // A terminal notification can synchronously unsubscribe even a different viewer.
    const active = [...this.feeds.values()].map(feed => ({ feed, viewers: [...feed.viewers] }));
    for (const { feed, viewers } of active) {
      for (const send of viewers) {
        try {
          send({ type: "snapshot", reason: "unavailable" });
        } catch {
          // A disconnected client must not prevent the remaining feeds from draining.
        }
      }
      feed.close();
    }
    this.feeds.clear();
    this.clients.clear();
    this.viewers = 0;
    this.shuttingDown = false;
  }

  watch(pool: string, tf: ChartTimeframe, ip: string, send: Send): () => void {
    if (this.shuttingDown) {
      send({ type: "snapshot", reason: "unavailable" });
      return () => {};
    }
    const key = pool + ":" + tf;
    const streams = this.clients.get(ip) ?? new Map<string, number>();
    const count = [...streams.values()].reduce((sum, n) => sum + n, 0);
    const existing = this.feeds.get(key);
    if ((!existing && this.feeds.size >= MAX_STREAMS) || this.viewers >= MAX_VIEWERS ||
        count >= MAX_PER_IP || (!streams.has(key) && streams.size >= this.maxStreamsPerIp)) {
      send({ type: "snapshot", reason: "capacity" });
      return () => {};
    }
    const feed = existing ?? { viewers: new Set<Send>(), subscribed: false, close: () => {} };
    streams.set(key, (streams.get(key) ?? 0) + 1);
    this.clients.set(ip, streams);
    this.viewers += 1;
    const leave = () => {
      if (!feed.viewers.delete(notify)) return;
      this.viewers -= 1;
      const remaining = (streams.get(key) ?? 1) - 1;
      if (remaining > 0) streams.set(key, remaining);
      else streams.delete(key);
      if (!streams.size) this.clients.delete(ip);
      if (feed.viewers.size === 0) {
        this.feeds.delete(key);
        feed.close();
      }
    };
    const notify: Send = event => {
      try {
        send(event);
      } catch {
        // A cancelled or stalled downstream must not keep a paid feed alive.
        leave();
      }
      if (event.type === "snapshot") leave();
    };
    feed.viewers.add(notify);
    if (!existing) {
      this.feeds.set(key, feed);
      void this.start(feed, pool, tf);
    } else if (feed.subscribed) {
      notify({ type: "subscribed" });
    }
    return leave;
  }

  private async start(feed: Feed, pool: string, tf: ChartTimeframe) {
    let disposed = false;
    feed.close = () => { disposed = true; };
    const publish = (event: CandleEvent) => {
      for (const viewer of feed.viewers) viewer(event);
    };
    const fallback = (reason: StreamStop) => {
      if (disposed || !feed.viewers.size) return;
      publish({ type: "snapshot", reason });
    };

    let socket: WebSocket;
    try {
      const allowed = await this.budget.canStream();
      if (disposed || !feed.viewers.size) return;
      if (!allowed) return this.stopForBudget();
      socket = this.dial();
    } catch {
      return fallback("unavailable");
    }
    let lastContact = Date.now();
    const opened = lastContact;
    let pending: TerminalCandle[] = [];
    let phase: "welcome" | "confirm" | "pool" | "live" = "welcome";

    // Keep the most recent complete sample for each bucket. A flush may straddle a minute.
    const flush = setInterval(() => {
      if (!pending.length) return;
      const bars = pending;
      pending = [];
      publish({ type: "candles", pool, tf, bars });
    }, 1000);
    flush.unref?.();
    const heartbeat = setInterval(async () => {
      try {
        const now = Date.now();
        if ((!feed.subscribed && now - opened >= 10_000) || now - lastContact > 35_000) {
          return fallback("unavailable");
        }
        const allowed = await this.budget.canStream();
        if (disposed || !feed.viewers.size) return;
        if (!allowed) return this.stopForBudget();
        publish({ type: "heartbeat" });
      } catch {
        fallback("unavailable");
      }
    }, 10_000);
    heartbeat.unref?.();
    feed.close = () => {
      if (disposed) return;
      disposed = true;
      clearInterval(flush);
      clearInterval(heartbeat);
      pending = [];
      socket.terminate();
    };
    const send = (message: object) => {
      try {
        if (socket.readyState !== WebSocket.OPEN) return fallback("unavailable");
        socket.send(JSON.stringify(message), err => { if (err) fallback("unavailable"); });
      } catch {
        fallback("unavailable");
      }
    };
    socket.on("error", () => fallback("unavailable"));
    socket.on("close", () => fallback("unavailable"));
    socket.on("ping", () => { lastContact = Date.now(); });
    socket.on("message", data => {
      if (disposed || !feed.viewers.size) return;
      if (!this.budget.recordFrame()) return this.stopForBudget();
      lastContact = Date.now();
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return fallback("unavailable");
      }
      if (!msg || typeof msg !== "object" || msg.type === "reject_subscription" ||
          (typeof msg.code === "number" && msg.code >= 4000)) return fallback("unavailable");
      if (msg.type === "welcome" && phase === "welcome") {
        phase = "confirm";
        send({ command: "subscribe", identifier });
      } else if (msg.type === "confirm_subscription" && msg.identifier === identifier && phase === "confirm") {
        phase = "pool";
        send({
          command: "message", identifier,
          data: JSON.stringify({ "network_id:pool_addresses": ["solana:" + pool],
            interval: tf, token: "base", action: "set_pools" }),
        });
      } else if (msg.code === 2000 && phase === "pool") {
        phase = "live";
        feed.subscribed = true;
        publish({ type: "subscribed" });
      } else if (phase === "live") {
        const bar = parsePoolBar(msg, pool, tf, lastContact);
        if (bar) pending = mergeLiveBar(pending, bar);
      }
    });
  }
}

const node = globalThis as typeof globalThis & { __daNeonCandles?: CandleHub };
export function candleHub() {
  return node.__daNeonCandles ??= new CandleHub(coinGeckoBudget());
}
