import { fetchSwapReceipt, type SwapReceipt } from "@/lib/swap-receipt";
import { isValidSolanaPubkey } from "@/lib/solana-wallet-client";
import { NextRequest, NextResponse } from "next/server";
import {
  resolveSolanaRpcCandidates,
  sanitizeRpcEndpointLabel,
} from "@/lib/jupiter-simulate";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

export const maxDuration = 30;

const BASE58_SIG_RE = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
const RPC_TIMEOUT_MS = 3_500;
const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

function sanitizeRpcErrorMessage(raw: unknown, fallback: string): string {
  const msg =
    raw instanceof Error
      ? raw.message
      : typeof raw === "string"
        ? raw
        : "";
  if (!msg) return fallback;
  const firstLine = msg.split(/\r?\n/)[0]?.trim() ?? "";
  if (!firstLine) return fallback;
  if (
    /this operation was aborted|the operation was aborted|aborterror|timeout(?:error)?|timed?\s*out/i.test(
      firstLine
    )
  ) {
    return "Solana RPC request timed out";
  }
  const scrubbed = firstLine
    .replace(/https?:\/\/[^\s"'<>]+/gi, (match) => {
      try {
        return new URL(match).hostname;
      } catch {
        return "[rpc-endpoint]";
      }
    })
    .replace(/wss?:\/\/[^\s"'<>]+/gi, "[ws-endpoint]")
    .replace(
      /(api[-_]?key|token|secret|auth|password)\s*[=:]\s*[^\s&;,]+/gi,
      "$1=[redacted]"
    )
    .replace(/\bat\s+\S+\s+\([^)]+\)/g, "")
    .trim();
  if (!scrubbed) return fallback;
  return scrubbed.length > 200 ? `${scrubbed.slice(0, 197)}...` : scrubbed;
}

export interface SolanaConfirmResponse {
  status:
    | "finalized"
    | "confirmed"
    | "processed"
    | "failed"
    | "pending"
    | "expired";
  slot: number | null;
  confirmationStatus: string | null;
  err: unknown | null;
  receipt?: SwapReceipt | null;
  messageMismatch?: boolean;
  currentBlockHeight?: number | null;
  rpcEndpointLabel: string;
}

export async function GET(request: NextRequest) {
  const clientIp = getClientIp(request);
  const rl = checkRateLimit(`solana-confirm:${clientIp}`, {
    limit: 180,
    windowMs: 60_000,
  });
  if (!rl.ok) {
    return NextResponse.json(
      { error: "Too many confirmation polling requests. Please wait a moment." },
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

  const signature = (request.nextUrl.searchParams.get("signature") || "").trim();

  if (!signature || !BASE58_SIG_RE.test(signature)) {
    return NextResponse.json(
      { error: "Valid base58 Solana transaction signature is required" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const query = request.nextUrl.searchParams;
  const messageHash = query.get("messageHash") ?? undefined;
  if (messageHash !== undefined && !/^[0-9a-f]{64}$/.test(messageHash)) {
    return NextResponse.json({ error: "Invalid message digest" }, { status: 400, headers: NO_STORE_HEADERS });
  }
  const wallet = query.get("wallet")?.trim() ?? "";
  const inputMint = query.get("inputMint")?.trim() ?? "";
  const outputMint = query.get("outputMint")?.trim() ?? "";
  const canVerifyReceipt = [wallet, inputMint, outputMint].every(isValidSolanaPubkey);
  if (messageHash !== undefined && !canVerifyReceipt) {
    return NextResponse.json(
      { error: "A message digest requires a valid wallet, inputMint and outputMint" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }
  const rawLvbh = request.nextUrl.searchParams.get("lastValidBlockHeight");
  let lastValidBlockHeight: number | null = null;
  if (rawLvbh !== null && rawLvbh.trim() !== "") {
    const trimmed = rawLvbh.trim();
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isSafeInteger(parsed) && parsed > 0) {
        lastValidBlockHeight = parsed;
      }
    }
  }

  const candidates = resolveSolanaRpcCandidates(process.env.SOLANA_RPC_URL);
  let lastError = "Unable to query transaction status on Solana Mainnet RPC";
  let lastLabel =
    candidates.length > 0 ? sanitizeRpcEndpointLabel(candidates[0]) : "solana-rpc";

  let missing: SolanaConfirmResponse | null = null;
  let unindexed: SolanaConfirmResponse | null = null;
  for (const rpcUrl of candidates) {
    const rpcLabel = sanitizeRpcEndpointLabel(rpcUrl);
    lastLabel = rpcLabel;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), RPC_TIMEOUT_MS);
    try {
      const res = await fetch(rpcUrl, {
        method: "POST", redirect: "error",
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
      const json = (await res.json().catch(() => null)) as {
        id?: number;
        jsonrpc?: string;
        result?: {
          value?: Array<{
            slot?: number;
            err?: unknown;
            confirmationStatus?: string | null;
          } | null>;
        };
        error?: { message?: string };
      } | null;
      if (json?.error) {
        lastError = sanitizeRpcErrorMessage(
          json.error.message,
          `${rpcLabel} RPC error`
        );
        continue;
      }

      const list = json?.result?.value;
      if (json?.id !== 1 || json.jsonrpc !== "2.0" || !Array.isArray(list) || list.length !== 1) {
        lastError = "Incomplete RPC status response";
        continue;
      }
      const entry = list[0];
      if (entry === null) {
        let currentBlockHeight: number | null = null;
        if (lastValidBlockHeight !== null) {
          try {
            const bhRes = await fetch(rpcUrl, {
              method: "POST", redirect: "error",
              headers: {
                "Content-Type": "application/json",
                Accept: "application/json",
              },
              body: JSON.stringify({
                jsonrpc: "2.0",
                id: 2,
                method: "getBlockHeight",
                params: [{ commitment: "confirmed" }],
              }),
              signal: controller.signal,
              cache: "no-store",
            });
            if (bhRes.ok) {
              const bhJson = (await bhRes.json().catch(() => null)) as {
                result?: unknown;
                error?: unknown;
                jsonrpc?: string;
                id?: number;
              } | null;
              if (
                bhJson?.id === 2 && bhJson.jsonrpc === "2.0" && !bhJson.error &&
                typeof bhJson.result === "number" &&
                Number.isSafeInteger(bhJson.result) && bhJson.result > 0
              ) {
                currentBlockHeight = bhJson.result;
              }
            }
          } catch {
            // This node has no block-height evidence.
          }
        }
        // An RPC may be behind or not retain history. Other nodes can still
        // have a confirmed signature after the blockhash window closes.
        const expired = lastValidBlockHeight !== null && currentBlockHeight !== null &&
          currentBlockHeight > lastValidBlockHeight;
        // Among nodes missing the signature, keep the highest verified height.
        if (!missing || (currentBlockHeight !== null && currentBlockHeight > (missing.currentBlockHeight ?? 0))) {
          missing = {
            status: expired ? "expired" : "pending", slot: null, confirmationStatus: null,
            err: expired ? "Blockhash expired. Check wallet history." : null,
            currentBlockHeight, rpcEndpointLabel: rpcLabel,
          };
        }
        continue;
      }

      const { slot, err, confirmationStatus } = entry;
      if (typeof slot !== "number" || !Number.isSafeInteger(slot) || slot <= 0 || err === undefined ||
          (err !== null && !(typeof err === "string" && err.length) &&
            !(typeof err === "object" && !Array.isArray(err) && Object.keys(err).length)) ||
          (confirmationStatus !== "processed" && confirmationStatus !== "confirmed" &&
            confirmationStatus !== "finalized")) {
        lastError = "Invalid RPC signature status";
        continue;
      }
      // A processed error may be on a fork. Keep polling before declaring failure.
      const status = err === null ? confirmationStatus :
        confirmationStatus === "processed" ? "pending" : "failed";

      const payload: SolanaConfirmResponse = {
        status,
        slot,
        confirmationStatus,
        err,
        rpcEndpointLabel: rpcLabel,
      };
      if (status === "confirmed" || status === "finalized") {
        if (canVerifyReceipt) {
          // Indexer lag must not downgrade a confirmed signature or invent a fill.
          const result = await fetchSwapReceipt(rpcUrl, {
            wallet, signature, inputMint, outputMint, slot, messageHash,
          }, controller.signal).catch(() => null);
          if (!result) {
            if (!unindexed || status === "finalized") unindexed = { ...payload, receipt: null };
            continue;
          }
          Object.assign(payload, result);
          if (unindexed?.status === "finalized" && unindexed.slot === slot) {
            payload.status = payload.confirmationStatus = "finalized";
          }
        }
      }
      if (unindexed && status !== "confirmed" && status !== "finalized") continue;
      return NextResponse.json(payload, { status: 200, headers: NO_STORE_HEADERS });
    } catch (err) {
      lastError = `${rpcLabel}: ${sanitizeRpcErrorMessage(err, "RPC failed")}`;
    } finally {
      clearTimeout(timer);
    }
  }

  if (unindexed || missing) return NextResponse.json(unindexed ?? missing, { headers: NO_STORE_HEADERS });
  return NextResponse.json(
    {
      error: sanitizeRpcErrorMessage(
        lastError,
        "Unable to query transaction status on Solana Mainnet RPC"
      ),
      rpcEndpointLabel: lastLabel,
    },
    { status: 502, headers: NO_STORE_HEADERS }
  );
}
