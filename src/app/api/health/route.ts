import { NextRequest, NextResponse } from "next/server";

/**
 * Lightweight zero-dependency healthcheck endpoint for Cloud Run, Render, Docker, and uptime monitors.
 * Intentionally makes ZERO upstream calls (no CoinGecko, no Solana RPC, no Jupiter, no LLM).
 */
export async function GET(request: NextRequest) {
  // Touch request URL so Next.js 16 (cacheComponents: true) always serves a live dynamic timestamp
  void request.url;

  return NextResponse.json(
    {
      ok: true,
      timestamp: new Date().toISOString(),
    },
    {
      status: 200,
      headers: {
        "Cache-Control": "no-store, no-cache, must-revalidate",
      },
    }
  );
}
