import { NextRequest, NextResponse } from "next/server";
import { ProtocolTxRequestSchema } from "@/lib/protocol-tx/types";
import {
  checkRateLimit,
  getClientIp,
  readJsonBodyWithLimit,
} from "@/lib/rate-limit";

export const maxDuration = 60;

const NO_STORE_HEADERS = { "Cache-Control": "no-store, max-age=0" } as const;
const MAX_BODY_BYTES = 32_768;

// Preserve the request contract for old clients. Only /api/protocol-simulate builds dry runs.
export async function POST(request: NextRequest) {
  const clientIp = getClientIp(request);
  const rl = checkRateLimit(`protocol-tx:${clientIp}`, {
    limit: 25,
    windowMs: 60_000,
  });
  if (!rl.ok) {
    return NextResponse.json(
      { error: "Too many protocol transaction requests. Please wait a moment." },
      {
        status: 429,
        headers: {
          ...NO_STORE_HEADERS,
          "Retry-After": String(rl.retryAfterSec),
        },
      }
    );
  }

  const bodyRes = await readJsonBodyWithLimit(request, MAX_BODY_BYTES);
  if (!bodyRes.ok) {
    return NextResponse.json(
      { error: bodyRes.error },
      { status: bodyRes.status, headers: NO_STORE_HEADERS }
    );
  }

  const parsed = ProtocolTxRequestSchema.safeParse(bodyRes.data);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Invalid protocol transaction parameters",
        details: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
      },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  return NextResponse.json(
    {
      ok: false,
      transactions: [],
      code: "SIMULATION_ONLY",
      error: "Pipeline signing and relay are disabled. Use the Terminal for a single swap.",
    },
    { status: 403, headers: NO_STORE_HEADERS }
  );
}
