import type { UTCTimestamp } from "lightweight-charts";
import type { TerminalCandle } from "@/terminal/types";

export interface LinePoint {
  time: UTCTimestamp;
  value: number;
}

export interface ProIndicatorBundle {
  ma7: LinePoint[];
  ma25: LinePoint[];
  ema20: LinePoint[];
  ema50: LinePoint[];
  vwap: LinePoint[];
  bbUpper: LinePoint[];
  bbMiddle: LinePoint[];
  bbLower: LinePoint[];
  rsi14: LinePoint[];
  ma7Map: Map<number, number>;
  ma25Map: Map<number, number>;
  ema20Map: Map<number, number>;
  ema50Map: Map<number, number>;
  vwapMap: Map<number, number>;
  rsi14Map: Map<number, number>;
}

function computeSma(
  candles: TerminalCandle[],
  period: number,
): { points: LinePoint[]; map: Map<number, number> } {
  const points: LinePoint[] = [];
  const map = new Map<number, number>();
  if (candles.length < period) return { points, map };

  let sum = 0;
  for (let i = 0; i < candles.length; i += 1) {
    sum += candles[i].close;
    if (i >= period) {
      sum -= candles[i - period].close;
    }
    if (i >= period - 1) {
      const val = sum / period;
      if (Number.isFinite(val)) {
        const t = candles[i].time;
        points.push({ time: t as UTCTimestamp, value: val });
        map.set(t, val);
      }
    }
  }
  return { points, map };
}

function computeEma(
  candles: TerminalCandle[],
  period: number,
): { points: LinePoint[]; map: Map<number, number> } {
  const points: LinePoint[] = [];
  const map = new Map<number, number>();
  if (candles.length < period) return { points, map };

  let seedSum = 0;
  for (let i = 0; i < period; i += 1) {
    seedSum += candles[i].close;
  }
  let ema = seedSum / period;
  const k = 2 / (period + 1);

  const seedTime = candles[period - 1].time;
  if (Number.isFinite(ema)) {
    points.push({ time: seedTime as UTCTimestamp, value: ema });
    map.set(seedTime, ema);
  }

  for (let i = period; i < candles.length; i += 1) {
    ema = candles[i].close * k + ema * (1 - k);
    if (Number.isFinite(ema)) {
      const t = candles[i].time;
      points.push({ time: t as UTCTimestamp, value: ema });
      map.set(t, ema);
    }
  }
  return { points, map };
}

function computeBollingerBands(
  candles: TerminalCandle[],
  period = 20,
  stdMult = 2,
): { bbUpper: LinePoint[]; bbMiddle: LinePoint[]; bbLower: LinePoint[] } {
  const bbUpper: LinePoint[] = [];
  const bbMiddle: LinePoint[] = [];
  const bbLower: LinePoint[] = [];
  if (candles.length < period) return { bbUpper, bbMiddle, bbLower };

  for (let i = period - 1; i < candles.length; i += 1) {
    let sum = 0;
    for (let j = i - period + 1; j <= i; j += 1) {
      sum += candles[j].close;
    }
    const mean = sum / period;

    let sqSum = 0;
    for (let j = i - period + 1; j <= i; j += 1) {
      const diff = candles[j].close - mean;
      sqSum += diff * diff;
    }
    const std = Math.sqrt(Math.max(sqSum / period, 0));
    const upper = mean + stdMult * std;
    const lower = mean - stdMult * std;

    if (Number.isFinite(mean) && Number.isFinite(upper) && Number.isFinite(lower)) {
      const t = candles[i].time as UTCTimestamp;
      bbUpper.push({ time: t, value: upper });
      bbMiddle.push({ time: t, value: mean });
      bbLower.push({ time: t, value: lower });
    }
  }
  return { bbUpper, bbMiddle, bbLower };
}

function computeVwap(
  candles: TerminalCandle[],
): { points: LinePoint[]; map: Map<number, number> } {
  const points: LinePoint[] = [];
  const map = new Map<number, number>();
  if (candles.length === 0) return { points, map };

  // Reset per UTC day for intraday series (<12h bar spacing); cumulative for daily+
  let isIntraday = false;
  if (candles.length >= 2) {
    const diffs: number[] = [];
    for (let i = 1; i < Math.min(candles.length, 16); i += 1) {
      const d = candles[i].time - candles[i - 1].time;
      if (d > 0) diffs.push(d);
    }
    if (diffs.length > 0) {
      diffs.sort((a, b) => a - b);
      const medianStep = diffs[Math.floor(diffs.length / 2)];
      isIntraday = medianStep < 43_200;
    }
  }

  let currentDay = -1;
  let cumPv = 0;
  let cumVol = 0;

  for (let i = 0; i < candles.length; i += 1) {
    const c = candles[i];
    if (isIntraday) {
      const day = Math.floor(c.time / 86_400);
      if (day !== currentDay) {
        currentDay = day;
        cumPv = 0;
        cumVol = 0;
      }
    }

    const typicalPrice = (c.high + c.low + c.close) / 3;
    const vol = Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 0;
    cumPv += typicalPrice * vol;
    cumVol += vol;

    const vwapVal = cumVol > 0 ? cumPv / cumVol : typicalPrice;
    if (Number.isFinite(vwapVal)) {
      points.push({ time: c.time as UTCTimestamp, value: vwapVal });
      map.set(c.time, vwapVal);
    }
  }

  return { points, map };
}

function computeWilderRsi(
  candles: TerminalCandle[],
  period = 14,
): { points: LinePoint[]; map: Map<number, number> } {
  const points: LinePoint[] = [];
  const map = new Map<number, number>();
  if (candles.length <= period) return { points, map };

  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i += 1) {
    const delta = candles[i].close - candles[i - 1].close;
    if (delta > 0) gainSum += delta;
    else if (delta < 0) lossSum += -delta;
  }

  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;

  const pushPoint = (idx: number, g: number, l: number) => {
    let rsi: number;
    if (g === 0 && l === 0) rsi = 50;
    else if (l === 0) rsi = 100;
    else if (g === 0) rsi = 0;
    else rsi = 100 - 100 / (1 + g / l);

    const clamped = Math.min(100, Math.max(0, rsi));
    const rounded = Math.round(clamped * 100) / 100;
    const t = candles[idx].time;
    points.push({ time: t as UTCTimestamp, value: rounded });
    map.set(t, rounded);
  };

  pushPoint(period, avgGain, avgLoss);

  for (let i = period + 1; i < candles.length; i += 1) {
    const delta = candles[i].close - candles[i - 1].close;
    const gain = delta > 0 ? delta : 0;
    const loss = delta < 0 ? -delta : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    pushPoint(i, avgGain, avgLoss);
  }

  return { points, map };
}

export function computeProIndicators(candles: TerminalCandle[]): ProIndicatorBundle {
  const clean = candles.filter(
    (c) =>
      Number.isFinite(c.time) &&
      Number.isFinite(c.open) &&
      Number.isFinite(c.high) &&
      Number.isFinite(c.low) &&
      Number.isFinite(c.close),
  );

  const ma7Res = computeSma(clean, 7);
  const ma25Res = computeSma(clean, 25);
  const ema20Res = computeEma(clean, 20);
  const ema50Res = computeEma(clean, 50);
  const vwapRes = computeVwap(clean);
  const bbRes = computeBollingerBands(clean, 20, 2);
  const rsiRes = computeWilderRsi(clean, 14);

  return {
    ma7: ma7Res.points,
    ma25: ma25Res.points,
    ema20: ema20Res.points,
    ema50: ema50Res.points,
    vwap: vwapRes.points,
    bbUpper: bbRes.bbUpper,
    bbMiddle: bbRes.bbMiddle,
    bbLower: bbRes.bbLower,
    rsi14: rsiRes.points,
    ma7Map: ma7Res.map,
    ma25Map: ma25Res.map,
    ema20Map: ema20Res.map,
    ema50Map: ema50Res.map,
    vwapMap: vwapRes.map,
    rsi14Map: rsiRes.map,
  };
}
