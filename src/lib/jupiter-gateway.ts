import { fetchWithCoinGeckoBudget } from "@/lib/coingecko-budget";
// Several timeout helpers also call CoinGecko and Solana RPC. Only attach
// a server credential on the exact Jupiter origin and never follow redirects.
export async function fetchWithJupiterKey(url: string, init: RequestInit): Promise<Response> {
  if (!url.startsWith("https://api.jup.ag/swap/v1/")) return fetchWithCoinGeckoBudget(url, init);
  const headers = new Headers(init.headers);
  const key = typeof window === "undefined" && process.env.JUPITER_API_KEY?.trim();
  if (key) headers.set("x-api-key", key);
  const options = { ...init, headers, redirect: "error" as const };
  if ((init.method ?? "GET").toUpperCase() !== "GET" ||
      new URL(url).pathname !== "/swap/v1/quote") return fetch(url, options);

  // One retry within the caller's original deadline. Long server backoffs
  // are surfaced immediately rather than serving a stale price.
  let delay = 200;
  let response: Response | undefined;
  try {
    response = await fetch(url, options);
  } catch (err) {
    if (init.signal?.aborted || !(err instanceof TypeError)) throw err;
  }
  if (response) {
    if (![429, 502, 503, 504].includes(response.status)) return response;
    const retryAfter = response.headers.get("Retry-After");
    if (retryAfter !== null) {
      delay = /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 :
        Math.max(0, Date.parse(retryAfter) - Date.now());
      if (!Number.isFinite(delay) || delay > 1000) return response;
    } else if (response.status === 429) {
      return response;
    }
    void response.body?.cancel().catch(() => {});
  }
  const signal = init.signal;
  signal?.throwIfAborted();
  if (delay) await new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, delay);
    signal?.addEventListener("abort", abort, { once: true });
  });
  signal?.throwIfAborted();
  return fetch(url, options);
}
