import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  checkRateLimit,
  getClientIp,
  readJsonBodyWithLimit,
} from "@/lib/rate-limit";

export const maxDuration = 30;

const NO_STORE_HEADERS = { "Cache-Control": "no-store, max-age=0" } as const;
const MAX_BODY_BYTES = 16_384;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

const SolanaSendRequestSchema = z.object({
  signedTransactionBase64: z
    .string()
    .trim()
    .min(64, "signedTransactionBase64 is required")
    .max(4_096, "signedTransactionBase64 exceeds Solana transaction size limit")
    .refine(
      (v) => BASE64_RE.test(v),
      "signedTransactionBase64 must be valid base64"
    ),
});

// Legacy clients may still POST here. Never deserialize or relay the supplied bytes.
export async function POST(request: NextRequest) {
  const clientIp = getClientIp(request);
  const rl = checkRateLimit(`solana-send:${clientIp}`, {
    limit: 20,
    windowMs: 60_000,
  });
  if (!rl.ok) {
    return NextResponse.json(
      { ok: false, error: "Too many transaction broadcast requests. Please wait a moment." },
      {
        status: 429,
        headers: {
          ...NO_STORE_HEADERS,
          "Retry-After": String(rl.retryAfterSec),
          "X-RateLimit-Remaining": "0",
        },
      }
    );
  }

  const bodyRes = await readJsonBodyWithLimit(request, MAX_BODY_BYTES);
  if (!bodyRes.ok) {
    return NextResponse.json(
      { ok: false, error: bodyRes.error },
      { status: bodyRes.status, headers: NO_STORE_HEADERS }
    );
  }

  const parsed = SolanaSendRequestSchema.safeParse(bodyRes.data);
  if (!parsed.success) {
    return NextResponse.json(
      {
        ok: false,
        error: "Invalid signed transaction broadcast payload",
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
