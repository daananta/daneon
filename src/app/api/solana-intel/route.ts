import { NextRequest, NextResponse } from "next/server";
import { fetchTokenSafetyAndTrades } from "@/lib/coingecko";
import {
  evaluateUnifiedSolanaRisk,
  fetchSolanaMintOnChainIntel,
} from "@/lib/solana-onchain";

export const maxDuration = 60;

export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams;
  const mint = (sp.get("mint") || "").trim();
  const pool = (sp.get("pool") || "").trim();
  const symbol = (sp.get("symbol") || "TOKEN").trim() || "TOKEN";

  if (!mint) {
    return NextResponse.json(
      { error: "mint query parameter is required" },
      { status: 400 }
    );
  }

  const [coingecko, onChain] = await Promise.all([
    fetchTokenSafetyAndTrades(mint, pool, symbol),
    fetchSolanaMintOnChainIntel(mint),
  ]);

  const { riskScore, verdict, criticalAlerts } = evaluateUnifiedSolanaRisk(
    onChain,
    coingecko
  );

  return NextResponse.json({
    coingecko,
    onChain,
    riskScore,
    verdict,
    criticalAlerts,
    fetchedAt: new Date().toISOString(),
  });
}
