import { NextRequest, NextResponse } from "next/server";
import { fetchSolanaPools, getCoinGeckoModeLabel } from "@/lib/coingecko";
import { PoolPresetSchema } from "@/lib/types";

export async function GET(request: NextRequest) {
  const query = request.nextUrl.searchParams.get("q") || undefined;
  const rawPreset = request.nextUrl.searchParams.get("preset") || "top-solana";
  const parsedPreset = PoolPresetSchema.safeParse(rawPreset);
  const preset = parsedPreset.success ? parsedPreset.data : "top-solana";

  const { pools, source } = await fetchSolanaPools(query, preset);
  const apiMode = getCoinGeckoModeLabel();

  return NextResponse.json(
    {
      pools,
      preset,
      source,
      apiMode,
      fetchedAt: new Date().toISOString(),
    },
    { headers: { "Cache-Control": "public, s-maxage=20, stale-while-revalidate=40" } }
  );
}
