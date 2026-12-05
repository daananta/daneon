import { NextRequest, NextResponse } from "next/server";
import { fetchPoolOhlcv90d } from "@/lib/coingecko";

export async function GET(request: NextRequest) {
  const address = request.nextUrl.searchParams.get("address")?.trim();
  const spotParam = Number(request.nextUrl.searchParams.get("spot") || "150");

  if (!address) {
    return NextResponse.json(
      { error: "Missing pool address parameter" },
      { status: 400 }
    );
  }

  const { candles, source } = await fetchPoolOhlcv90d(
    address,
    Number.isFinite(spotParam) && spotParam > 0 ? spotParam : 150
  );

  return NextResponse.json({
    address,
    candles,
    days: candles.length,
    source,
    fetchedAt: new Date().toISOString(),
  });
}
