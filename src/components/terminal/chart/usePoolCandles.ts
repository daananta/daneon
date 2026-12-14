"use client";

import { useEffect, useState, type RefObject } from "react";
import { validBar, type CandleEvent, type StreamStop } from "@/lib/live-candles/series";
import type { ChartTimeframe, TerminalCandle } from "@/terminal/types";

export function observeChart(node: HTMLElement, setVisible: (visible: boolean) => void) {
  let inView = typeof IntersectionObserver === "undefined";
  let active = true;
  const sync = () => setVisible(active && inView && !document.hidden);
  const hide = () => { active = false; sync(); };
  const show = () => { active = true; sync(); };
  const observer = inView ? null : new IntersectionObserver(entries => {
    const entry = entries.at(-1);
    inView = !!entry?.isIntersecting && entry.intersectionRatio > 0;
    sync();
  }, { threshold: [0, 0.001] });
  observer?.observe(node);
  if (!observer) sync();
  document.addEventListener("visibilitychange", sync);
  window.addEventListener("pagehide", hide);
  window.addEventListener("pageshow", show);
  return () => {
    observer?.disconnect();
    document.removeEventListener("visibilitychange", sync);
    window.removeEventListener("pagehide", hide);
    window.removeEventListener("pageshow", show);
  };
}

export function useChartVisibility(root: RefObject<HTMLElement | null>) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (root.current) return observeChart(root.current, setVisible);
  }, [root]);
  return visible;
}

type Status = "connecting" | "waiting" | "live" | StreamStop;
export function watchCandles(
  pool: string, tf: ChartTimeframe, status: (value: Status) => void,
  onBars: (bars: TerminalCandle[]) => void,
) {
  let source: EventSource | undefined;
  let retry: number | undefined;
  let watchdog: number | undefined;
  let quiet: number | undefined;
  let delay = 2_000;

  function disconnect() {
    window.clearTimeout(watchdog);
    window.clearTimeout(quiet);
    window.clearTimeout(retry);
    const feed = source;
    source = undefined;
    feed?.close();
  }
  function fallback(reason: StreamStop) {
    disconnect();
    status(reason);
    if (reason === "disabled") return;
    const wait = reason === "budget" ? 300_000 : reason === "capacity" ? 60_000 :
      Math.floor(delay * (0.75 + Math.random() * 0.5));
    retry = window.setTimeout(connect, wait);
    if (reason === "unavailable") delay = Math.min(60_000, delay * 2);
  }
  function connect() {
    const qs = new URLSearchParams({ pool, tf });
    let feed: EventSource;
    try {
      feed = new EventSource("/api/terminal/candles/live?" + qs);
    } catch {
      return fallback("unavailable");
    }
    source = feed;
    feed.onopen = () => { if (source === feed) status("connecting"); };
    const timedOut = () => { if (source === feed) fallback("unavailable"); };
    watchdog = window.setTimeout(timedOut, 25_000);
    feed.onerror = timedOut;
    feed.onmessage = event => {
      if (source !== feed) return;
      let msg: CandleEvent;
      try { msg = JSON.parse(event.data); }
      catch { return fallback("unavailable"); }
      if (msg?.type === "lease-end") {
        disconnect();
        retry = window.setTimeout(connect, 250 + Math.floor(Math.random() * 1250));
        return;
      }
      window.clearTimeout(watchdog);
      watchdog = window.setTimeout(timedOut, 25_000);
      if (msg?.type === "snapshot") return fallback(msg.reason);
      if (msg?.type === "heartbeat" || msg?.type === "subscribed") {
        delay = 2_000;
        if (msg.type === "subscribed") status("waiting");
        return;
      }
      if (msg?.type !== "candles" || msg.pool !== pool || msg.tf !== tf ||
          !Array.isArray(msg.bars) || !msg.bars.length || !msg.bars.every(bar => validBar(bar, tf))) {
        return fallback("unavailable");
      }
      delay = 2_000;
      onBars(msg.bars);
      status("live");
      window.clearTimeout(quiet);
      quiet = window.setTimeout(() => status("waiting"), 15_000);
    };
  }
  connect();
  return disconnect;
}

export function usePoolCandles(
  pool: string, tf: ChartTimeframe, enabled: boolean, onBars: (bars: TerminalCandle[]) => void,
): Status {
  const [state, setState] = useState<{ scope: string; value: Status }>();
  const scope = pool + ":" + tf;
  useEffect(() => {
    if (!enabled || !pool || typeof EventSource === "undefined") return;
    const report = (value: Status) => setState(prev =>
      prev?.scope === scope && prev.value === value ? prev : { scope, value });
    return watchCandles(pool, tf, report, onBars);
  }, [enabled, pool, tf, scope, onBars]);
  if (typeof EventSource === "undefined" && enabled) return "disabled";
  return enabled && state?.scope === scope ? state.value : "connecting";
}
