import { NextRequest, NextResponse } from "next/server";
import { fetchJupiterLiveQuote } from "@/lib/solana-onchain";

function parseNumericParam(
  raw: string | null,
  fallback: number,
  min: number,
  max: number
): number {
  if (raw === null || raw.trim() === "") return fallback;
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams;
  const outputMint = (sp.get("outputMint") || sp.get("mint") || "").trim();

  if (!outputMint) {
    return NextResponse.json(
      { error: "outputMint query parameter is required" },
      { status: 400 }
    );
  }

  const amountUsd = parseNumericParam(sp.get("amountUsd"), 2_000, 1, 10_000_000);
  const poolReserveUsd = parseNumericParam(
    sp.get("poolReserveUsd"),
    500_000,
    0,
    5_000_000_000
  );
  const feeBps = parseNumericParam(sp.get("feeBps"), 25, 0, 1_000);

  const rawDecimals = sp.get("outputDecimals");
  const parsedDecimals =
    rawDecimals !== null && rawDecimals.trim() !== ""
      ? Number(rawDecimals)
      : undefined;
  const outputDecimals =
    parsedDecimals !== undefined &&
    Number.isFinite(parsedDecimals) &&
    parsedDecimals >= 0 &&
    parsedDecimals <= 18
      ? Math.round(parsedDecimals)
      : undefined;

  const bundle = await fetchJupiterLiveQuote({
    outputMint,
    outputDecimals,
    amountUsd,
    poolReserveUsd,
    feeBps,
  });

  return NextResponse.json({
    quote: bundle.quote,
    comparisonCurve: bundle.comparisonCurve,
    fetchedAt: bundle.fetchedAt,
  });
}
