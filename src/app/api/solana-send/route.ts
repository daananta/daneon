import { canSignMainnet } from "@/lib/execution-policy";
import { NextRequest, NextResponse } from "next/server";
import { VersionedTransaction } from "@solana/web3.js";
import { z } from "zod";
import {
  resolveSolanaRpcCandidates,
  sanitizeRpcEndpointLabel,
} from "@/lib/jupiter-simulate";
import { sanitizeProtocolTxError } from "@/lib/protocol-tx";
import {
  checkRateLimit,
  getClientIp,
  readJsonBodyWithLimit,
} from "@/lib/rate-limit";

export const maxDuration = 30;

const NO_STORE_HEADERS = { "Cache-Control": "no-store, max-age=0" } as const;
const MAX_BODY_BYTES = 16_384;
const MAX_SOLANA_TX_BYTES = 1_232;
const RPC_SEND_TIMEOUT_MS = 10_000;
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

interface RawRpcSendResponse {
  result?: string;
  error?: {
    code?: number;
    message?: string;
    data?: unknown;
  };
}

/**
 * POST /api/solana-send
 * Server-side broadcast relay for fully-signed Solana Mainnet `VersionedTransaction`s
 * (avoids browser CORS / public RPC 403 failures while verifying every required
 * signature slot is populated before forwarding to the Solana RPC failover pool).
 */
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

  if (!canSignMainnet("pipeline", "relay")) {
    return NextResponse.json(
      { ok: false, transactions: [], code: "SIMULATION_ONLY", error: "Pipeline signing and relay are disabled. Use the Terminal for a single swap." },
      { status: 403, headers: NO_STORE_HEADERS }
    );
  }

  const { signedTransactionBase64 } = parsed.data;

  // Validate exact binary deserialization & non-zero required signatures
  const rawBytes = Buffer.from(signedTransactionBase64, "base64");
  if (rawBytes.length === 0 || rawBytes.length > MAX_SOLANA_TX_BYTES) {
    return NextResponse.json(
      {
        ok: false,
        code: "INVALID_TX_BYTES",
        error: `Serialized Solana transaction length (${rawBytes.length} bytes) must be 1..${MAX_SOLANA_TX_BYTES} bytes`,
      },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  let tx: VersionedTransaction;
  try {
    tx = VersionedTransaction.deserialize(rawBytes);
  } catch {
    return NextResponse.json(
      {
        ok: false,
        code: "INVALID_VERSIONED_TX",
        error: "signedTransactionBase64 could not be deserialized as a VersionedTransaction",
      },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const numRequired = tx.message.header.numRequiredSignatures;
  if (numRequired < 1 || tx.signatures.length < numRequired) {
    return NextResponse.json(
      {
        ok: false,
        code: "MISSING_SIGNATURE",
        error: `Transaction is missing required signature slots (required=${numRequired}, present=${tx.signatures.length})`,
      },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  for (let i = 0; i < numRequired; i += 1) {
    const sig = tx.signatures[i];
    const isAllZero =
      !sig || sig.length !== 64 || sig.every((byte) => byte === 0);
    if (isAllZero) {
      const signerPubkey =
        tx.message.staticAccountKeys[i]?.toBase58() ?? `signer#${i}`;
      return NextResponse.json(
        {
          ok: false,
          code: "MISSING_SIGNATURE",
          error: `Missing signature for required signer ${signerPubkey} (index ${i}/${numRequired})`,
        },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }
  }

  const candidates = resolveSolanaRpcCandidates(process.env.SOLANA_RPC_URL);
  let lastError = "All Solana Mainnet RPC endpoints failed to broadcast transaction";
  let lastEndpoint =
    candidates.length > 0 ? sanitizeRpcEndpointLabel(candidates[0]) : "solana-rpc";

  for (const rpcUrl of candidates) {
    const endpoint = sanitizeRpcEndpointLabel(rpcUrl);
    lastEndpoint = endpoint;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), RPC_SEND_TIMEOUT_MS);

    try {
      const res = await fetch(rpcUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "sendTransaction",
          params: [
            signedTransactionBase64,
            {
              encoding: "base64",
              // Server-enforced preflight: never allow untrusted client callers to bypass RPC preflight checks
              skipPreflight: false,
              preflightCommitment: "confirmed",
              maxRetries: 3,
            },
          ],
        }),
        signal: controller.signal,
        cache: "no-store",
      });

      if (res.status === 429 || res.status === 403 || res.status >= 500 || !res.ok) {
        lastError = `${endpoint} returned HTTP ${res.status}`;
        continue;
      }

      const json = (await res.json()) as RawRpcSendResponse;
      if (typeof json.result === "string" && json.result.length >= 64) {
        return NextResponse.json(
          {
            ok: true,
            signature: json.result,
            endpoint,
          },
          { status: 200, headers: NO_STORE_HEADERS }
        );
      }

      if (json.error) {
        const cleanMsg = sanitizeProtocolTxError(
          json.error.message,
          `${endpoint} sendTransaction RPC error`
        );
        const isTransient =
          json.error.code === -32005 ||
          /rate|limit|busy|timeout|429|node\s+is\s+behind|unhealthy/i.test(
            cleanMsg
          );
        if (isTransient) {
          lastError = cleanMsg;
          continue;
        }
        return NextResponse.json(
          {
            ok: false,
            code: "RPC_SEND_REJECTED",
            error: cleanMsg,
            rpcErr: json.error,
            endpoint,
          },
          { status: 422, headers: NO_STORE_HEADERS }
        );
      }

      lastError = `${endpoint} returned an empty sendTransaction response`;
    } catch (err) {
      lastError = `${endpoint}: ${sanitizeProtocolTxError(
        err,
        "sendTransaction RPC failed"
      )}`;
    } finally {
      clearTimeout(timer);
    }
  }

  return NextResponse.json(
    {
      ok: false,
      code: "RPC_BROADCAST_FAILED",
      error: sanitizeProtocolTxError(
        lastError,
        "Failed to broadcast Solana transaction"
      ),
      endpoint: lastEndpoint,
    },
    { status: 502, headers: NO_STORE_HEADERS }
  );
}
