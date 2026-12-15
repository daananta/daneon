import { NextRequest, NextResponse } from "next/server";
import { sanitizeUpstreamError } from "@/lib/error-sanitize";
import { positiveAtoms } from "@/lib/swap-intent";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import {
  fetchJupiterDirectSwapQuote,
  MissingMintDecimals,
  fetchJupiterLiveQuote,
  USDC_MINT,
} from "@/lib/solana-onchain";
import { isValidSolanaPubkey } from "@/lib/solana-wallet-client";

function parseOptionalDecimals(raw: string | null): number | undefined {
  if (raw === null || raw.trim() === "") return undefined;
  const parsed = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isInteger(parsed) || parsed < 0 || parsed > 18) return undefined;
  return parsed;
}

export async function GET(request: NextRequest) {
  try {
    const response = await getQuote(request);
    response.headers.set("Cache-Control", "no-store");
    response.headers.set("X-Server-Time-Ms", String(Date.now()));
    return response;
  } catch (err) {
    const headers = { "Cache-Control": "no-store" };
    if (err instanceof MissingMintDecimals) {
      return NextResponse.json(
        { error: err.message },
        { status: err.reason === "mismatch" ? 400 : 503, headers }
      );
    }
    return NextResponse.json(
      { error: sanitizeUpstreamError(err, "Jupiter quote unavailable", "Jupiter quote request timed out") },
      { status: 502, headers }
    );
  }
}

async function getQuote(request: NextRequest) {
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

  const poolReserveUsd = Number(sp.get("poolReserveUsd") ?? 0);
  const feeBps = sp.has("feeBps") ? Number(sp.get("feeBps")) : undefined;
  if (!Number.isFinite(poolReserveUsd) || poolReserveUsd < 0 || (sp.has("poolReserveUsd") && !sp.get("poolReserveUsd")?.trim()) ||
      (feeBps !== undefined && (!sp.get("feeBps")?.trim() || !Number.isFinite(feeBps) || feeBps < 0 || feeBps > 10_000))) {
    return NextResponse.json({ error: "Invalid pool comparison parameters" }, { status: 400 });
  }
  const slippageBps = Number(sp.get("slippageBps") ?? 50);
  if (!Number.isInteger(slippageBps) || slippageBps < 1 || slippageBps > 5000 ||
      (sp.has("amountRaw") && sp.has("amountUsd"))) {
    return NextResponse.json({ error: "Invalid slippage or ambiguous amount" }, { status: 400 });
  }
  const inputDecimals = parseOptionalDecimals(sp.get("inputDecimals"));
  const outputDecimals = parseOptionalDecimals(sp.get("outputDecimals"));
  if ((sp.has("inputDecimals") && inputDecimals === undefined) ||
      (sp.has("outputDecimals") && outputDecimals === undefined)) {
    return NextResponse.json({ error: "Decimals must be an integer between 0 and 18" }, { status: 400 });
  }
  const amountRaw = (sp.get("amountRaw") || "").trim();

  // Fast 2-way exact quote mode (used by live Buy & Sell Swap UI for exact fractional amounts)
  if (sp.has("amountRaw")) {
    if (!positiveAtoms(amountRaw)) {
      return NextResponse.json({ error: "amountRaw must be a positive u64" }, { status: 400 });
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
      serverNowMs: Date.now(),
    });
  }

  if (inputMint !== USDC_MINT || (inputDecimals !== undefined && inputDecimals !== 6)) {
    return NextResponse.json({ error: "amountUsd requires USDC input" }, { status: 400 });
  }
  const amountUsd = Number(sp.get("amountUsd") ?? 2000);
  if (!Number.isFinite(amountUsd) || amountUsd < 0.01 || amountUsd > 10_000_000 ||
      Math.round(amountUsd * 1_000_000) / 1_000_000 !== amountUsd) {
    return NextResponse.json({ error: "Invalid USDC quantity" }, { status: 400 });
  }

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
