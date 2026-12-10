import { NextRequest, NextResponse } from "next/server";
import { fetchSolanaPools, getCoinGeckoModeLabel } from "@/lib/coingecko";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { PoolPresetSchema } from "@/lib/types";

export async function GET(request: NextRequest) {
  const clientIp = getClientIp(request);
  const rl = checkRateLimit(`pools:${clientIp}`, {
    limit: 120,
    windowMs: 60_000,
  });
  if (!rl.ok) {
    return NextResponse.json(
      { error: "Too many pool lookup requests. Please wait a moment." },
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
