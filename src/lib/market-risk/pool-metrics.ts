export function measurement(raw: unknown, kind: "count" | "unsigned" | "signed" = "unsigned"): number | null {
  if (typeof raw !== "number" && (typeof raw !== "string" || !/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(raw.trim()))) return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || (kind !== "signed" && n < 0) || (kind === "count" && !Number.isSafeInteger(n))) return null;
  return n;
}

export function computePoolHealth(
  reserveUsd: number,
  volume24hUsd: number,
  buys: number,
  sells: number
): {
  score: number;
  label: "Strong" | "Moderate" | "Thin";
} {
  let score = 40;
  if (reserveUsd >= 5_000_000) score += 35;
  else if (reserveUsd >= 1_000_000) score += 28;
  else if (reserveUsd >= 250_000) score += 18;
  else if (reserveUsd >= 75_000) score += 8;
  else score -= 12;

  const volToTvl = volume24hUsd / Math.max(reserveUsd, 1);
  if (volToTvl >= 0.15 && volToTvl <= 6) score += 15;
  else if (volToTvl > 15) score -= 10;

  const totalTx = buys + sells;
  if (totalTx >= 500) score += 10;
  else if (totalTx >= 100) score += 5;
  else if (totalTx === 0 || volume24hUsd <= 0) score -= 25;

  const clamped = Math.max(15, Math.min(99, Math.round(score)));
  const label: "Strong" | "Moderate" | "Thin" =
    clamped >= 75 ? "Strong" : clamped >= 50 ? "Moderate" : "Thin";
  return { score: clamped, label };
}
