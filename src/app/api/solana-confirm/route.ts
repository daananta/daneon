import { NextRequest, NextResponse } from "next/server";
import {
  resolveSolanaRpcCandidates,
  sanitizeRpcEndpointLabel,
} from "@/lib/jupiter-simulate";

export const maxDuration = 30;

const BASE58_SIG_RE = /^[1-9A-HJ-NP-Za-km-z]{64,96}$/;
const RPC_TIMEOUT_MS = 5_000;
const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

export interface SolanaConfirmResponse {
  status: "finalized" | "confirmed" | "processed" | "failed" | "pending";
  slot: number | null;
  confirmationStatus: string | null;
  err: unknown | null;
  rpcEndpointLabel: string;
}

export async function GET(request: NextRequest) {
  const signature = (request.nextUrl.searchParams.get("signature") || "").trim();

  if (!signature || !BASE58_SIG_RE.test(signature)) {
    return NextResponse.json(
      { error: "Valid base58 Solana transaction signature is required" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const candidates = resolveSolanaRpcCandidates(process.env.SOLANA_RPC_URL);
  let lastError = "Unable to query transaction status on Solana Mainnet RPC";
  let lastLabel =
    candidates.length > 0 ? sanitizeRpcEndpointLabel(candidates[0]) : "solana-rpc";

  for (const rpcUrl of candidates) {
    const rpcLabel = sanitizeRpcEndpointLabel(rpcUrl);
    lastLabel = rpcLabel;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), RPC_TIMEOUT_MS);
    try {
      const res = await fetch(rpcUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "getSignatureStatuses",
          params: [[signature], { searchTransactionHistory: true }],
        }),
        signal: controller.signal,
        cache: "no-store",
      });
      if (res.status === 429 || res.status >= 500 || !res.ok) {
        lastError = `${rpcLabel} returned HTTP ${res.status}`;
        continue;
      }
      const json = (await res.json()) as {
        result?: {
          value?: Array<{
            slot?: number;
            err?: unknown;
            confirmationStatus?: string | null;
          } | null>;
        };
        error?: { message?: string };
      };
      if (json.error && !json.result) {
        lastError = json.error.message || `${rpcLabel} RPC error`;
        continue;
      }

      const entry = json.result?.value?.[0] ?? null;
      if (!entry) {
        const payload: SolanaConfirmResponse = {
          status: "pending",
          slot: null,
          confirmationStatus: null,
          err: null,
          rpcEndpointLabel: rpcLabel,
        };
        return NextResponse.json(payload, { status: 200, headers: NO_STORE_HEADERS });
      }

      const slot = typeof entry.slot === "number" ? entry.slot : null;
      const err = entry.err ?? null;
      const confirmationStatus =
        typeof entry.confirmationStatus === "string" ? entry.confirmationStatus : null;

      let status: SolanaConfirmResponse["status"] = "pending";
      if (err !== null) {
        status = "failed";
      } else if (confirmationStatus === "finalized") {
        status = "finalized";
      } else if (confirmationStatus === "confirmed") {
        status = "confirmed";
      } else if (confirmationStatus === "processed") {
        status = "processed";
      }

      const payload: SolanaConfirmResponse = {
        status,
        slot,
        confirmationStatus,
        err,
        rpcEndpointLabel: rpcLabel,
      };
      return NextResponse.json(payload, { status: 200, headers: NO_STORE_HEADERS });
    } catch (err) {
      lastError =
        err instanceof Error ? `${rpcLabel}: ${err.message}` : `${rpcLabel}: RPC failed`;
    } finally {
      clearTimeout(timer);
    }
  }

  return NextResponse.json(
    { error: lastError, rpcEndpointLabel: lastLabel },
    { status: 502, headers: NO_STORE_HEADERS }
  );
}
