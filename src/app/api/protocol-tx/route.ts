import { canSignMainnet } from "@/lib/execution-policy";
import { NextRequest, NextResponse } from "next/server";
import {
  buildProtocolTransaction,
  ProtocolTxRequestSchema,
  sanitizeProtocolTxError,
} from "@/lib/protocol-tx";
import {
  checkRateLimit,
  getClientIp,
  readJsonBodyWithLimit,
} from "@/lib/rate-limit";

export const maxDuration = 60;

const NO_STORE_HEADERS = { "Cache-Control": "no-store, max-age=0" } as const;
const MAX_BODY_BYTES = 32_768;

/**
 * POST /api/protocol-tx
 * Server-side builder for REAL unsigned/ephemeral-signed Solana Mainnet
 * VersionedTransactions across Jupiter, Jito, Kamino, Orca, Raydium, and Meteora.
 * Always runs real `simulateTransaction` verifying target program CPI before returning.
 */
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

  if (!canSignMainnet("pipeline", parsed.data.protocol)) {
    return NextResponse.json(
      { ok: false, transactions: [], code: "SIMULATION_ONLY", error: "Pipeline signing and relay are disabled. Use the Terminal for a single swap." },
      { status: 403, headers: NO_STORE_HEADERS }
    );
  }

  try {
    // ZERO-BYPASS: Never honor client-supplied `dryRunMode` on signable TX endpoint.
    const result = await buildProtocolTransaction({
      ...parsed.data,
      dryRunMode: false,
    });
    const simFailed =
      !result.ok ||
      !result.simulation ||
      result.simulation.rpcErr !== null ||
      !result.simulation.targetProgramInvoked;
    if (simFailed) {
      const status =
        result.code === "DANGER_RISK_CONFIRM_REQUIRED"
          ? 403
          : result.code === "SAFETY_GATE_UNAVAILABLE"
            ? 503
            : result.code === "QUOTE_DRIFT_EXCEEDED"
              ? 409
              : result.code === "INVALID_PAIR" || result.code === "INVALID_AMOUNT"
                ? 400
                : 422;
      return NextResponse.json(
        {
          ...result,
          ok: false,
          transactions: [],
          code: result.code ?? "SIMULATION_FAILED",
          error:
            result.error ??
            result.simulation?.errSummary ??
            "Mainnet preflight simulation failed — refusing to return signable transactions.",
        },
        { status, headers: NO_STORE_HEADERS }
      );
    }

    return NextResponse.json(result, { status: 200, headers: NO_STORE_HEADERS });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: sanitizeProtocolTxError(
          err,
          "Protocol transaction build failed"
        ),
      },
      { status: 502, headers: NO_STORE_HEADERS }
    );
  }
}
