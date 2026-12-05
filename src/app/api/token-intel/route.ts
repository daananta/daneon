import { NextRequest, NextResponse } from "next/server";
import { fetchTokenSafetyAndTrades } from "@/lib/coingecko";

export async function GET(request: NextRequest) {
  const mint = request.nextUrl.searchParams.get("mint")?.trim();
  const pool = request.nextUrl.searchParams.get("pool")?.trim();
  const symbol = request.nextUrl.searchParams.get("symbol")?.trim() || "TOKEN";

  if (!mint || !pool) {
    return NextResponse.json(
      { error: "Both mint and pool parameters are required" },
      { status: 400 }
    );
  }

  const intel = await fetchTokenSafetyAndTrades(mint, pool, symbol);

  return NextResponse.json({
    intel,
    fetchedAt: new Date().toISOString(),
  });
}
