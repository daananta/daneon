import { describe, expect, it } from "vitest";
import { computeProIndicators } from "@/components/terminal/chart/indicators";
import type { TerminalCandle } from "@/terminal/types";

function makeSeries(
  closes: number[],
  opts?: { stepSec?: number; startSec?: number; volumes?: number[]; spread?: number },
): TerminalCandle[] {
  const stepSec = opts?.stepSec ?? 900; // 15m default
  const startSec = opts?.startSec ?? 1_700_006_400; // 00:00:00 UTC aligned
  const spread = opts?.spread ?? 1;
  return closes.map((close, idx) => {
    const prev = idx > 0 ? closes[idx - 1] : close;
    const high = Math.max(prev, close) + spread;
    const low = Math.min(prev, close) - spread;
    return {
      time: startSec + idx * stepSec,
      open: prev,
      high,
      low,
      close,
      volume: opts?.volumes ? opts.volumes[idx] : 1_000 + idx * 50,
    };
  });
}

describe("computeProIndicators", () => {
  it("handles empty and short candle arrays safely without NaN or Infinity", () => {
    const empty = computeProIndicators([]);
    expect(empty.ma7).toEqual([]);
    expect(empty.ma25).toEqual([]);
    expect(empty.ema20).toEqual([]);
    expect(empty.ema50).toEqual([]);
    expect(empty.vwap).toEqual([]);
    expect(empty.bbUpper).toEqual([]);
    expect(empty.rsi14).toEqual([]);

    const short = computeProIndicators(makeSeries([10, 11, 12, 13, 14, 15, 16, 17, 18, 19]));
    expect(short.ma7).toHaveLength(4); // 10 - 7 + 1
    expect(short.ma25).toHaveLength(0);
    expect(short.ema20).toHaveLength(0);
    expect(short.ema50).toHaveLength(0);
    expect(short.bbMiddle).toHaveLength(0);
    expect(short.rsi14).toHaveLength(0);
    expect(short.vwap).toHaveLength(10);
  });

  it("computes exact MA7, MA25, EMA20, EMA50, and matching lookup maps", () => {
    const closes = Array.from({ length: 60 }, (_, i) => 100 + i * 2);
    const candles = makeSeries(closes);
    const res = computeProIndicators(candles);

    expect(res.ma7).toHaveLength(54);
    expect(res.ma25).toHaveLength(36);
    expect(res.ema20).toHaveLength(41);
    expect(res.ema50).toHaveLength(11);

    // First MA7 = avg(100, 102, 104, 106, 108, 110, 112) = 106
    expect(res.ma7[0].value).toBeCloseTo(106, 6);
    expect(res.ma7Map.get(candles[6].time)).toBeCloseTo(106, 6);

    // First MA25 = avg(100..148) = 124
    expect(res.ma25[0].value).toBeCloseTo(124, 6);
    expect(res.ma25Map.get(candles[24].time)).toBeCloseTo(124, 6);

    // First EMA20 seed equals SMA(20) = avg(100..138) = 119; next = 140*(2/21) + 119*(19/21) = 121
    expect(res.ema20[0].value).toBeCloseTo(119, 6);
    expect(res.ema20[1].value).toBeCloseTo(121, 6);
    expect(res.ema20Map.get(candles[20].time)).toBeCloseTo(121, 6);

    // First EMA50 seed equals SMA(50) = avg(100..198) = 149
    expect(res.ema50[0].value).toBeCloseTo(149, 6);
    expect(res.ema50Map.get(candles[49].time)).toBeCloseTo(149, 6);
  });

  it("computes Bollinger Bands (20, 2) accurately for both flat and volatile series", () => {
    const flat = computeProIndicators(makeSeries(Array.from({ length: 25 }, () => 50), { spread: 0 }));
    expect(flat.bbMiddle).toHaveLength(6);
    expect(flat.bbUpper[0].value).toBe(50);
    expect(flat.bbMiddle[0].value).toBe(50);
    expect(flat.bbLower[0].value).toBe(50);

    // Alternating [90, 110] over 20 bars -> mean = 100, population std = 10, upper = 120, lower = 80
    const alt = Array.from({ length: 22 }, (_, i) => (i % 2 === 0 ? 90 : 110));
    const res = computeProIndicators(makeSeries(alt));
    expect(res.bbMiddle[0].value).toBeCloseTo(100, 6);
    expect(res.bbUpper[0].value).toBeCloseTo(120, 6);
    expect(res.bbLower[0].value).toBeCloseTo(80, 6);
  });

  it("computes Wilder RSI(14) accurately across monotonic, flat, and mixed series", () => {
    const up = computeProIndicators(makeSeries(Array.from({ length: 20 }, (_, i) => 100 + i)));
    expect(up.rsi14).toHaveLength(6);
    expect(up.rsi14.every((p) => p.value === 100)).toBe(true);

    const down = computeProIndicators(makeSeries(Array.from({ length: 20 }, (_, i) => 200 - i)));
    expect(down.rsi14.every((p) => p.value === 0)).toBe(true);

    const flat = computeProIndicators(makeSeries(Array.from({ length: 20 }, () => 120), { spread: 0 }));
    expect(flat.rsi14.every((p) => p.value === 50)).toBe(true);

    // 15-bar mixed series: 10 gains of +2, 4 losses of -1 -> avgGain=20/14, avgLoss=4/14, RS=5 -> 83.33
    const closes = [100];
    for (const d of [2, -1, 2, 2, -1, 2, 2, 2, -1, 2, 2, -1, 2, 2, -4]) {
      closes.push(closes[closes.length - 1] + d);
    }
    const candles = makeSeries(closes);
    const mixed = computeProIndicators(candles);
    expect(mixed.rsi14).toHaveLength(2);
    expect(mixed.rsi14[0].value).toBeCloseTo(83.33, 2);
    expect(mixed.rsi14Map.get(candles[14].time)).toBeCloseTo(83.33, 2);
    // Wilder bar 16: avgGain=(20/14*13)/14, avgLoss=(4/14*13 + 4)/14 = 108/196 -> RS=260/108 -> RSI=70.65
    expect(mixed.rsi14[1].value).toBeCloseTo(70.65, 2);
  });

  it("computes session-reset intraday VWAP and handles zero-volume bars without NaN", () => {
    const dayStart = 1_700_006_400; // exact UTC midnight
    const candles: TerminalCandle[] = [
      { time: dayStart + 0, open: 10, high: 12, low: 9, close: 12, volume: 100 }, // tp = 11
      { time: dayStart + 900, open: 12, high: 15, low: 12, close: 15, volume: 300 }, // tp = 14
      // Next UTC day -> intraday VWAP resets!
      { time: dayStart + 86_400, open: 20, high: 23, low: 17, close: 20, volume: 0 }, // tp = 20, zero vol
      { time: dayStart + 87_300, open: 20, high: 26, low: 20, close: 26, volume: 200 }, // tp = 24
    ];
    const res = computeProIndicators(candles);
    expect(res.vwap).toHaveLength(4);
    expect(res.vwap[0].value).toBeCloseTo(11, 6);
    // (11*100 + 14*300) / 400 = 5300 / 400 = 13.25
    expect(res.vwap[1].value).toBeCloseTo(13.25, 6);
    expect(res.vwapMap.get(candles[1].time)).toBeCloseTo(13.25, 6);
    // Day 2 bar 1 (vol=0) falls back cleanly to typicalPrice=20
    expect(res.vwap[2].value).toBeCloseTo(20, 6);
    // Day 2 bar 2 (vol=200) resets cumVol to 200 -> 24
    expect(res.vwap[3].value).toBeCloseTo(24, 6);
  });
});
