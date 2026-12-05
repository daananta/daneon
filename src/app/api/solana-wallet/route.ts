import { NextRequest, NextResponse } from "next/server";
import { isValidSolanaPubkey } from "@/lib/solana-wallet-client";
import { fetchSolanaWalletPortfolio } from "@/lib/solana-wallet-rpc";

export const maxDuration = 60;

export async function GET(request: NextRequest) {
  const address = (request.nextUrl.searchParams.get("address") || "").trim();

  if (!address || !isValidSolanaPubkey(address)) {
    return NextResponse.json(
      { error: "Valid base58 Solana wallet address is required" },
      { status: 400 }
    );
  }

  try {
    const portfolio = await fetchSolanaWalletPortfolio(address);
    return NextResponse.json(portfolio);
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Failed to fetch Solana wallet portfolio",
      },
      { status: 502 }
    );
  }
}
