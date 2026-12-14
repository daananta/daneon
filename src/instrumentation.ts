export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const { candleHub } = await import("@/lib/live-candles/hub");
  // Check after the import so concurrent registrations cannot install duplicate listeners.
  const node = globalThis as typeof globalThis & { __daNeonShutdownHooked?: boolean };
  if (node.__daNeonShutdownHooked) return;
  node.__daNeonShutdownHooked = true;

  // End long-lived SSE responses and let Next.js drain the remaining HTTP requests.
  const shutdown = () => candleHub().shutdown();
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}
