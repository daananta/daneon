import Decimal from "decimal.js";
import { positiveAtoms } from "./swap-intent";

/** Preserve the exact token floor and one-atom changes, even above MAX_SAFE_INTEGER. */
export function formatQuoteAtoms(raw: string | null | undefined, decimals: number | null, signed = false): string {
  if (decimals === null || !Number.isInteger(decimals) || decimals < 0 || decimals > 18 || !raw) return "—";
  const negative = signed && raw.startsWith("-");
  const digits = negative ? raw.slice(1) : raw;
  if (digits === "0" && !negative) return "0";
  if (!positiveAtoms(digits)) return "—";
  const padded = digits.padStart(decimals + 1, "0");
  const cut = padded.length - decimals;
  const whole = BigInt(padded.slice(0, cut)).toLocaleString("en-US");
  const fraction = padded.slice(cut).replace(/0+$/, "");
  return (negative ? "−" : signed ? "+" : "") + whole + (fraction ? "." + fraction : "");
}

/** Preserve the distinction between a rounded change and an exceeded cost limit. */
export function formatQuoteDelta(pct: number, exceededLimitBps: number | null = null) {
  if (!Number.isFinite(pct)) return "—";
  if (pct === 0) return "0%";
  const sign = pct < 0 ? "−" : "+";
  const magnitude = Math.abs(pct);
  if (exceededLimitBps !== null && pct < 0 && Number(magnitude.toFixed(2)) === exceededLimitBps / 100) {
    const precise = Number(magnitude.toFixed(8));
    if (precise > exceededLimitBps / 100) return sign + precise.toLocaleString("en-US", { maximumFractionDigits: 8 }) + "%";
    if (exceededLimitBps > 0) return "<−" + (exceededLimitBps / 100).toFixed(2) + "%";
  }
  return sign + (magnitude < 0.0001
    ? magnitude.toLocaleString("en-US", { maximumSignificantDigits: 2 })
    : magnitude.toFixed(magnitude < 0.1 ? 4 : 2)) + "%";
}

/** Derive the displayed math from the same atomic amounts as the cost gate. */
export function quoteChangeMath(spent: string, returned: string) {
  if (!positiveAtoms(spent) || !positiveAtoms(returned)) return "—";
  const delta = new Decimal(returned).sub(spent).mul(100);
  const shown = delta.div(spent).toSignificantDigits(10);
  const exact = shown.mul(spent).equals(delta);
  return `(${returned} / ${spent} − 1) × 100 ${exact ? "=" : "≈"} ${shown.toString()}%`;
}
