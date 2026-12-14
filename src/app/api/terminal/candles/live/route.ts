import type { NextRequest } from "next/server";
import { getCoinGeckoApiConfig } from "@/lib/coingecko";
import { candleHub } from "@/lib/live-candles/hub";
import { isChartTimeframe, type CandleEvent } from "@/lib/live-candles/series";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { isValidSolanaPubkey } from "@/lib/solana-wallet-client";

const encoder = new TextEncoder();
const headers = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "private, no-store, no-transform",
  "X-Accel-Buffering": "no",
};
const encode = (event: CandleEvent) => encoder.encode("data: " + JSON.stringify(event) + "\n\n");

// Prevent an implicit HEAD probe from subscribing to a metered feed.
export function HEAD() {
  return new Response(null, { status: 405, headers: { Allow: "GET" } });
}

export function GET(request: NextRequest) {
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return new Response(null, { status: 403 });
  const ip = getClientIp(request);
  const rate = checkRateLimit("candles-live:" + ip, { limit: 30, windowMs: 60_000 });
  if (!rate.ok) return new Response(null, {
    status: 429, headers: { "Retry-After": String(rate.retryAfterSec) },
  });
  const pool = request.nextUrl.searchParams.get("pool") ?? "";
  const tf = request.nextUrl.searchParams.get("tf") ?? "";
  if (pool !== pool.trim() || !isValidSolanaPubkey(pool) || !isChartTimeframe(tf)) {
    return new Response(null, { status: 400 });
  }
  if (getCoinGeckoApiConfig().tierMode !== "pro") {
    return new Response(encode({ type: "snapshot", reason: "disabled" }), { headers });
  }

  let release: (() => void) | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      let unsub: (() => void) | null = null;
      // Bound orphaned connections even behind proxies that swallow disconnects.
      const lease = setTimeout(() => {
        enqueue(encode({ type: "lease-end" }));
        close();
      }, 5 * 60_000);
      lease.unref?.();
      function cleanup() {
        if (closed) return;
        closed = true;
        clearTimeout(lease);
        request.signal.removeEventListener("abort", close);
        release = undefined;
        unsub?.();
        unsub = null;
      }
      function close() {
        if (closed) return;
        cleanup();
        try {
          controller.close();
        } catch {
          // The reader may already have cancelled the stream.
        }
      }
      function enqueue(chunk: Uint8Array) {
        if (closed) return false;
        try {
          controller.enqueue(chunk);
          return true;
        } catch {
          close();
          return false;
        }
      }
      release = cleanup;
      if (request.signal.aborted) return close();
      request.signal.addEventListener("abort", close, { once: true });
      if (!enqueue(encoder.encode(": connected\n\n"))) return;
      const leave = candleHub().watch(pool, tf, ip, event => {
        if ((controller.desiredSize ?? 0) <= 0) return close();
        enqueue(encode(event));
        if (event.type === "snapshot") close();
      });
      // Admission can refuse synchronously, before watch returns the release function.
      if (closed) leave();
      else unsub = leave;
    },
    cancel() { release?.(); },
  }, { highWaterMark: 8 });
  return new Response(stream, { headers });
}
