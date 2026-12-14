// Route bundles can have separate module caches in the same Node process.
const runtime = globalThis as typeof globalThis & { __daNeonServerState?: Map<string, unknown> };

export function globalSingleton<T>(key: string, init: () => T): T {
  const state = runtime.__daNeonServerState ??= new Map<string, unknown>();
  if (!state.has(key)) state.set(key, init());
  return state.get(key) as T;
}

// Only this waiter goes away. Promise.race observes even a late rejection of
// the shared work, including when the caller was already disconnected.
export async function raceWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  const { promise: aborted, reject } = Promise.withResolvers<never>();
  const onAbort = () => reject(new DOMException("Request aborted", "AbortError"));
  if (signal.aborted) onAbort();
  else signal.addEventListener("abort", onAbort, { once: true });
  try {
    return await Promise.race([aborted, promise]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}
