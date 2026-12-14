import { NextRequest, NextResponse } from "next/server";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { isValidSolanaPubkey } from "@/lib/solana-wallet-client";
import { historicalEvidence, selectedEvidence, routeEvidence, thresholdEvidence } from "@/lib/market-risk/provider";
import { MARKET } from "@/lib/market-risk/policy";

export const maxDuration = 45;
const headers = { "Cache-Control": "no-store" };
const validKey = (value: string) => value === value.trim() && isValidSolanaPubkey(value);
const invalid = () => NextResponse.json({ error: "Invalid market request" }, { status: 400, headers });

export async function GET(request: NextRequest) {
  const limit = checkRateLimit("market-risk:" + getClientIp(request), { limit: 60, windowMs: 60_000 });
  if (!limit.ok) return NextResponse.json({ error: "Market request limit" }, {
    status: 429, headers: { ...headers, "Retry-After": String(limit.retryAfterSec) },
  });
  const q = request.nextUrl.searchParams;
  const mint = q.get("mint") ?? "";
  const kind = q.get("kind");
  try {
    if (kind === "kamino") {
      const collateral = q.get("collateral");
      if (collateral !== "SOL" && collateral !== "jitoSOL") return invalid();
      const { kaminoReference } = await import("@/lib/market-risk/kamino-reference");
      return NextResponse.json(await kaminoReference(collateral), { headers });
    }
    if (!validKey(mint)) return invalid();
    if (kind === "routes") {
      const addresses = (q.get("pools") ?? "").split(",");
      if (addresses.length > MARKET.maxPools || addresses.some(k => !validKey(k))) return invalid();
      const exits = q.get("exits")?.split(",") ?? [];
      if (exits.length > 2 || exits.some(key => !addresses.includes(key))) return invalid();
      return NextResponse.json(await routeEvidence([...new Set(addresses)], mint, exits, q.get("compare") === "1"), { headers });
    }
    const address = q.get("pool") ?? "", quote = q.get("quote") ?? "";
    if ((kind !== "pool" && kind !== "history" && kind !== "thresholds") || !validKey(address) ||
        !validKey(quote) || mint === quote) return invalid();
    const id = { address, base: mint, quote };
    if (kind === "thresholds") return NextResponse.json(await thresholdEvidence(id), { headers });
    return NextResponse.json(kind === "history" ? await historicalEvidence(id) : await selectedEvidence(id), { headers });
  } catch {
    return NextResponse.json({ error: "Market evidence unavailable" }, { status: 503, headers });
  }
}
