import type { ChartTimeframe, TerminalCandle } from "@/terminal/types";

export const BUCKET_SECONDS: Record<ChartTimeframe, number> = {
  "1m": 60, "5m": 300, "15m": 900, "1h": 3600, "4h": 14400, "1d": 86400,
};

export function isChartTimeframe(value: string): value is ChartTimeframe {
  return Object.hasOwn(BUCKET_SECONDS, value);
}

export type StreamStop = "budget" | "capacity" | "unavailable" | "disabled";
export type CandleEvent =
  | { type: "subscribed" | "heartbeat" }
  | { type: "lease-end" }
  | { type: "snapshot"; reason: StreamStop }
  | { type: "candles"; pool: string; tf: ChartTimeframe; bars: TerminalCandle[] };

function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

export function validBar(bar: TerminalCandle, tf: ChartTimeframe) {
  return bar && Number.isSafeInteger(bar.time) && bar.time > 0 && bar.time % BUCKET_SECONDS[tf] === 0 &&
    positive(bar.open) && positive(bar.close) && positive(bar.low) && positive(bar.high) &&
    bar.low <= Math.min(bar.open, bar.close) && Math.max(bar.open, bar.close) <= bar.high &&
    Number.isFinite(bar.volume) && bar.volume >= 0;
}

// G3 carries a complete USD snapshot for one bucket, including cumulative volume.
export function parsePoolBar(raw: unknown, pool: string, tf: ChartTimeframe, nowMs: number): TerminalCandle | null {
  const data = raw as Record<string, unknown> | null;
  if (data?.ch !== "G3" || data.n !== "solana" || data.pa !== pool ||
      data.i !== tf || data.to !== "base") return null;
  const bar = {
    time: data.t, open: data.o, high: data.h, low: data.l, close: data.c, volume: data.v,
  } as TerminalCandle;
  const now = Math.floor(nowMs / 1000);
  if (!validBar(bar, tf) || bar.time > now || now - bar.time >= BUCKET_SECONDS[tf] + 10) return null;
  return bar;
}

export function mergeLiveBar(bars: TerminalCandle[], bar: TerminalCandle): TerminalCandle[] {
  const last = bars.at(-1);
  if (!last || last.time < bar.time) return [...bars, bar];
  if (bar.time < last.time || bar.volume < last.volume) return bars;
  if (last.volume === bar.volume && last.close === bar.close && last.open === bar.open &&
      last.high === bar.high && last.low === bar.low) return bars;
  return [...bars.slice(0, -1), bar];
}

// REST corrects history, including a closed bar once a later bucket has been observed.
// A cached or slower response must not rewind a forming candle or erase newer buckets.
export function mergeHistory(
  previous: TerminalCandle[], incoming: TerminalCandle[], preserveHistory: boolean, stale: boolean,
): TerminalCandle[] {
  if (previous.length === 0) return incoming;
  if (!incoming.length || stale) return previous;
  const end = incoming.at(-1)!;
  const older = preserveHistory ? previous.filter(c => c.time < incoming[0].time) : [];
  const tail = previous.filter(c => c.time >= end.time);
  if (tail[0]?.time === end.time) {
    if (tail[0].volume > end.volume || (tail.length === 1 && tail[0].volume === end.volume)) {
      return [...older, ...incoming.slice(0, -1), ...tail];
    }
    tail.shift();
  }
  return [...older, ...incoming, ...tail];
}

export function changedTail(previous: TerminalCandle[], next: TerminalCandle[]): boolean {
  const n = previous.length;
  if (!n || (next.length !== n && next.length !== n + 1)) return false;
  const append = next.length === n + 1;
  if (append ? next[n].time <= previous[n - 1].time : next[n - 1].time !== previous[n - 1].time) return false;
  return previous.every((c, i) => (!append && i === n - 1) || c === next[i]);
}
