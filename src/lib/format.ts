/** Parse plain decimal input without silently turning a decimal comma into a larger order. */
export function parseLocaleNumber(
  raw: string,
  locale: "vi" | "en",
  opts?: { allowNegative?: boolean },
): number | null {
  let value = raw.trim().replace(/[\s$₫]/g, "");
  if (!value || (value.startsWith("-") && opts?.allowNegative !== true)) return null;
  // A Vietnamese fraction such as 0,125 overlaps the thousands pattern.
  if (locale === "vi" && /^-?0,\d+$/.test(value)) {
    value = value.replace(",", ".");
  } else if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(value)) {
    value = value.replaceAll(",", "");
  } else if (/^-?\d+,\d{1,2}$/.test(value) || (locale === "vi" && /^-?\d+,\d+$/.test(value))) {
    value = value.replace(",", ".");
  }
  if (!/^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function formatUsdCompact(value: number | null): string {
  if (value === null) return "—";
  if (!Number.isFinite(value)) return "$0";
  const clean = Math.abs(value) < 0.005 ? 0 : value;
  const abs = Math.abs(clean);
  const sign = clean < 0 ? "-" : "";
  if (abs >= 1_000_000_000) return `${sign}$${(abs / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${sign}$${(abs / 1_000).toFixed(1)}K`;
  return `${sign}$${abs.toFixed(2)}`;
}

const SUBSCRIPT_DIGITS = ["₀", "₁", "₂", "₃", "₄", "₅", "₆", "₇", "₈", "₉"] as const;

function toSubscriptNumber(n: number): string {
  return String(n)
    .split("")
    .map((ch) => SUBSCRIPT_DIGITS[Number(ch)] ?? ch)
    .join("");
}

export function formatTokenPrice(price: number): string {
  if (!Number.isFinite(price) || price <= 0) return "$0.00";
  if (price >= 1000) {
    return `$${price.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  }
  if (price >= 1) return `$${price.toFixed(2)}`;
  if (price >= 0.01) return `$${price.toFixed(4)}`;
  if (price >= 0.0001) return `$${price.toFixed(6)}`;
  // DexScreener / Birdeye subscript-zero formatting for micro-priced tokens (e.g. BONK: $0.0₅842)
  const exp = price.toExponential(3); // e.g. "1.423e-5"
  const [mantissaRaw, expRaw] = exp.split("e-");
  const zeroCount = expRaw ? Math.max(0, Number(expRaw) - 1) : 0;
  const sigDigits = (mantissaRaw ?? "").replace(".", "").replace(/0+$/, "") || "0";
  if (zeroCount >= 4 && zeroCount <= 12) {
    return `$0.0${toSubscriptNumber(zeroCount)}${sigDigits.slice(0, 4)}`;
  }
  return `$${price.toPrecision(4)}`;
}

export function formatSignedPct(value: number | null): string {
  if (value === null) return "—";
  if (!Number.isFinite(value) || value === 0) return "0.0%";
  const abs = Math.abs(value);
  const sign = value > 0 ? "+" : "-";
  if (abs < 0.0001) return `${sign}<0.0001%`;
  return `${sign}${abs.toFixed(abs < 0.01 ? 4 : abs < 0.1 ? 2 : 1)}%`;
}

export function formatSignedUsd(value: number): string {
  if (!Number.isFinite(value)) return "$0";
  const abs = Math.abs(value);
  if (abs === 0) return "$0";
  const sign = value > 0 ? "+" : "-";
  if (abs < 0.000001) return `${sign}<$0.000001`;
  return `${sign}$${abs.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: abs < 0.01 ? 6 : 2,
  })}`;
}
