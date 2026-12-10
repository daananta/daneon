import { NextRequest, NextResponse } from "next/server";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import {
  fetchJupiterDirectSwapQuote,
  fetchJupiterLiveQuote,
  USDC_MINT,
} from "@/lib/solana-onchain";
import { isValidSolanaPubkey } from "@/lib/solana-wallet-client";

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

function parseOptionalDecimals(raw: string | null): number | undefined {
  if (raw === null || raw.trim() === "") return undefined;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 18) return undefined;
  return Math.round(parsed);
}

export async function GET(request: NextRequest) {
  const clientIp = getClientIp(request);
  const rl = checkRateLimit(`jupiter-quote:${clientIp}`, {
    limit: 120,
    windowMs: 60_000,
  });
  if (!rl.ok) {
    return NextResponse.json(
      { error: "Too many quote requests. Please wait a moment." },
      {
        status: 429,
        headers: {
          "Cache-Control": "no-store",
          "Retry-After": String(rl.retryAfterSec),
          "X-RateLimit-Remaining": "0",
        },
      }
    );
  }

  const sp = request.nextUrl.searchParams;
  const inputMint = (sp.get("inputMint") || USDC_MINT).trim();
  const outputMint = (sp.get("outputMint") || sp.get("mint") || "").trim();

  if (!outputMint) {
    return NextResponse.json(
      { error: "outputMint query parameter is required" },
      { status: 400 }
    );
  }
  if (!isValidSolanaPubkey(inputMint) || !isValidSolanaPubkey(outputMint)) {
    return NextResponse.json(
      { error: "inputMint and outputMint must be valid Solana addresses" },
      { status: 400 }
    );
  }
  if (inputMint === outputMint) {
    return NextResponse.json(
      { error: "inputMint and outputMint must differ (self-swap not allowed)" },
      { status: 400 }
    );
  }

  const poolReserveUsd = parseNumericParam(
    sp.get("poolReserveUsd"),
    500_000,
    0,
    5_000_000_000
  );
  const feeBps = parseNumericParam(sp.get("feeBps"), 25, 0, 1_000);
  const slippageBps = Math.round(
    parseNumericParam(sp.get("slippageBps"), 50, 1, 5_000)
  );
  const inputDecimals = parseOptionalDecimals(sp.get("inputDecimals"));
  const outputDecimals = parseOptionalDecimals(sp.get("outputDecimals"));
  const amountRaw = (sp.get("amountRaw") || "").trim();

  // Fast 2-way exact quote mode (used by live Buy & Sell Swap UI for exact fractional amounts)
  if (amountRaw) {
    if (amountRaw.length > 30 || !/^\d+$/.test(amountRaw)) {
      return NextResponse.json(
        { error: "amountRaw must be a positive integer string up to 30 digits" },
        { status: 400 }
      );
    }
    if (BigInt(amountRaw) <= BigInt(0)) {
      return NextResponse.json(
        { error: "amountRaw must be greater than zero" },
        { status: 400 }
      );
    }

    const bundle = await fetchJupiterDirectSwapQuote({
      inputMint,
      outputMint,
      amountRaw,
      inputDecimals,
      outputDecimals,
      slippageBps,
      poolReserveUsd,
      feeBps,
    });

    return NextResponse.json({
      quote: bundle.quote,
      comparisonCurve: bundle.comparisonCurve,
      fetchedAt: bundle.fetchedAt,
    });
  }

  const amountUsd = parseNumericParam(
    sp.get("amountUsd"),
    2_000,
    0.01,
    10_000_000
  );

  const bundle = await fetchJupiterLiveQuote({
    outputMint,
    outputDecimals,
    amountUsd,
    poolReserveUsd,
    feeBps,
    slippageBps,
  });

  return NextResponse.json({
    quote: bundle.quote,
    comparisonCurve: bundle.comparisonCurve,
    fetchedAt: bundle.fetchedAt,
  });
}
