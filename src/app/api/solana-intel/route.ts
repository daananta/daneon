import { NextRequest, NextResponse } from "next/server";
import { fetchTokenSafetyAndTrades } from "@/lib/coingecko";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import {
  evaluateUnifiedSolanaRisk,
  fetchSolanaMintOnChainIntel,
  isMintIntelAtCapacity,
} from "@/lib/solana-onchain";
import { isValidSolanaPubkey } from "@/lib/solana-wallet-client";

export const maxDuration = 60;

export async function GET(request: NextRequest) {
  const clientIp = getClientIp(request);
  const rl = checkRateLimit(`solana-intel:${clientIp}`, {
    limit: 60,
    windowMs: 60_000,
  });
  if (!rl.ok) {
    return NextResponse.json(
      { error: "Too many Solana intel requests. Please wait a moment." },
      {
        status: 429,
        headers: {
          "Cache-Control": "no-store",
          "Retry-After": String(rl.retryAfterSec),
        },
      }
    );
  }

  const sp = request.nextUrl.searchParams;
  const mint = (sp.get("mint") || "").trim();
  const pool = (sp.get("pool") || "").trim();
  const symbol = ((sp.get("symbol") || "TOKEN").trim() || "TOKEN").slice(0, 24);

  if (!mint || !isValidSolanaPubkey(mint)) {
    return NextResponse.json(
      { error: "mint query parameter must be a valid Solana address" },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }
  if (pool && !isValidSolanaPubkey(pool)) {
    return NextResponse.json(
      { error: "pool query parameter must be a valid Solana address" },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (isMintIntelAtCapacity(mint)) {
    return NextResponse.json(
      { error: "Solana mint verification at capacity. Please retry." },
      {
        status: 503,
        headers: {
          "Cache-Control": "no-store",
          "Retry-After": "5",
        },
      }
    );
  }

  const [coingecko, onChain] = await Promise.all([
    fetchTokenSafetyAndTrades(mint, pool, ""),
    fetchSolanaMintOnChainIntel(mint),
  ]);

  if (!onChain.ok && onChain.error?.includes("503")) {
    return NextResponse.json(
      { error: "Solana mint verification at capacity. Please retry." },
      {
        status: 503,
        headers: {
          "Cache-Control": "no-store",
          "Retry-After": "5",
        },
      }
    );
  }

  const { riskScore, verdict, criticalAlerts } = evaluateUnifiedSolanaRisk(
    onChain,
    coingecko
  );

  return NextResponse.json({
    coingecko: { ...coingecko, symbol: coingecko.symbol || symbol },
    onChain,
    riskScore,
    verdict,
    criticalAlerts,
    fetchedAt: new Date().toISOString(),
  }, { headers: { "Cache-Control": "no-store" } });
}
