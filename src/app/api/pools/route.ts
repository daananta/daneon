import { sanitizeUpstreamError } from "@/lib/error-sanitize";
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

  const rawQuery = request.nextUrl.searchParams.get("q")?.trim() || "";
  const query = rawQuery ? rawQuery.slice(0, 64) : undefined;
  const rawPreset = request.nextUrl.searchParams.get("preset") || "top-solana";
  const parsedPreset = PoolPresetSchema.safeParse(rawPreset);
  const preset = parsedPreset.success ? parsedPreset.data : "top-solana";

  const { pools, source, fetchedAt, stale, error } = await fetchSolanaPools(query, preset);
  const apiMode = getCoinGeckoModeLabel();
  const isStale = Boolean(stale);

  return NextResponse.json(
    {
      pools,
      preset,
      source,
      stale: isStale,
      ...(error ? { error: sanitizeUpstreamError(error) } : {}),
      apiMode,
      fetchedAt: fetchedAt ?? null,
    },
    {
      headers: {
        "Cache-Control":
          error || isStale || pools.length === 0
            ? "no-store"
            : "public, max-age=0, s-maxage=10, must-revalidate",
      },
    }
  );
}
