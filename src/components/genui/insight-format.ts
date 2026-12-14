export function ageLabel(at: number | null | undefined, now: number) {
  if (!at || !Number.isFinite(at) || at <= 0 || at > now) return null;
  const seconds = Math.floor((now - at) / 1_000);
  if (seconds < 60) return seconds + "s";
  if (seconds < 3600) return Math.floor(seconds / 60) + "m";
  return new Date(at).toISOString().slice(0, 16).replace("T", " ") + " UTC";
}
export function sourceLabel(source?: string | null) {
  return source === "coingecko-pro" ? "CoinGecko Pro" : source === "geckoterminal-public" ? "GeckoTerminal" : source || "—";
}
export function usd(n: number) {
  return Number.isFinite(n) ? n.toLocaleString("en-US", { style: "currency", currency: "USD",
    ...(Math.abs(n) < 1 && n !== 0 ? { maximumSignificantDigits: 5 } : { maximumFractionDigits: 2 }) }) : "—";
}
export const pct = (n: number) => Number.isFinite(n) ? (n > 0 ? "+" : "") + n.toFixed(2) + "%" : "—";
