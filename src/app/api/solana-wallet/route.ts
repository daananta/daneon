import { sanitizeUpstreamError } from "@/lib/error-sanitize";
import { isRpcBackedOff, recordRpcFailure } from "@/lib/rpc-backoff";
import { raceWithSignal } from "@/lib/server-state";
import { createHash } from "crypto";
import { PublicKey } from "@solana/web3.js";
import { NextRequest, NextResponse } from "next/server";
import { resolveSolanaRpcCandidates } from "@/lib/jupiter-simulate";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import {
  isValidSolDomain,
  isValidSolanaPubkey,
  KNOWN_SOL_DOMAINS,
} from "@/lib/solana-wallet-client";
import { fetchSolanaWalletPortfolio } from "@/lib/solana-wallet-rpc";

export const maxDuration = 60;

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

const SNS_HASH_PREFIX = "SPL Name Service";
const SNS_NAME_PROGRAM_ID = new PublicKey("namesLPneVptA9Z5rqUDD9tMTWEJwofgaYwp8cawRkX");
const SNS_SOL_TLD_AUTHORITY = new PublicKey("58PwtjSDuFHuUkYjH9BYnnQKHfwo9reZhC2zMJv9JPkx");
const SNS_RPC_TIMEOUT_MS = 4_500;

/**
 * Trustless on-chain SPL Name Service (.sol) resolution directly via Solana Mainnet RPC
 * (`getAccountInfo` on the derived NameRegistry PDA; bytes 32..64 store the domain owner pubkey).
 */
async function resolveSolDomainOnChain(domain: string): Promise<string | null> {
  const clean = domain.trim().toLowerCase();
  if (KNOWN_SOL_DOMAINS[clean]) {
    return KNOWN_SOL_DOMAINS[clean];
  }
  const label = clean.replace(/\.sol$/, "");
  if (!label) return null;

  const hashed = createHash("sha256")
    .update(`${SNS_HASH_PREFIX}${label}`)
    .digest();
  const [domainPda] = await PublicKey.findProgramAddress(
    [hashed, Buffer.alloc(32), SNS_SOL_TLD_AUTHORITY.toBytes()],
    SNS_NAME_PROGRAM_ID
  );
  const pdaAddress = domainPda.toBase58();

  const rpcCandidates = resolveSolanaRpcCandidates(process.env.SOLANA_RPC_URL);
  for (const rpcUrl of rpcCandidates) {
    if (isRpcBackedOff(rpcUrl, "getAccountInfo")) continue;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SNS_RPC_TIMEOUT_MS);
    try {
      const res = await fetch(rpcUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "getAccountInfo",
          params: [pdaAddress, { encoding: "base64" }],
        }),
        signal: controller.signal,
        cache: "no-store",
      });
      if (!res.ok) {
        recordRpcFailure(rpcUrl, "getAccountInfo", res.status, res.headers?.get("retry-after"));
        continue;
      }
      const json = (await res.json()) as {
        result?: {
          value?: {
            owner?: string;
            data?: [string, string] | string;
          } | null;
        };
        error?: { code?: number; message?: string };
      };
      if (json.error) {
        if (typeof json.error.code === "number") {
          recordRpcFailure(rpcUrl, "getAccountInfo", json.error.code, res.headers?.get("retry-after"));
        }
        continue;
      }
      const value = json.result?.value;
      if (value === null) {
        // Account definitively does not exist on-chain
        return null;
      }
      if (!value || value.owner !== SNS_NAME_PROGRAM_ID.toBase58()) continue;
      if (Array.isArray(value.data) && value.data[1] !== "base64") continue;
      const b64 = Array.isArray(value.data) ? value.data[0] : value.data;
      if (typeof b64 !== "string" || !b64) continue;
      const raw = Buffer.from(b64, "base64");
      if (raw.length < 64 || raw.toString("base64") !== b64) continue;
      const ownerPubkey = new PublicKey(raw.subarray(32, 64)).toBase58();
      if (isValidSolanaPubkey(ownerPubkey)) return ownerPubkey;
    } catch {
      // Try next RPC candidate
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error("Solana domain lookup unavailable");
}

export async function GET(request: NextRequest) {
  const clientIp = getClientIp(request);
  const rl = checkRateLimit(`solana-wallet:${clientIp}`, {
    limit: 30,
    windowMs: 60_000,
  });
  if (!rl.ok) {
    return NextResponse.json(
      { error: "Too many wallet requests. Please wait a moment." },
      {
        status: 429,
        headers: {
          ...NO_STORE_HEADERS,
          "Retry-After": String(rl.retryAfterSec),
        },
      }
    );
  }

  if (request.signal.aborted) return new Response(null, { status: 499, headers: NO_STORE_HEADERS });
  const work = walletResponse(request);
  try {
    return await raceWithSignal(work, request.signal);
  } catch (err) {
    if (request.signal.aborted) return new Response(null, { status: 499, headers: NO_STORE_HEADERS });
    throw err;
  }
}

async function walletResponse(request: NextRequest) {
  const rawSlot = request.nextUrl.searchParams.get("minContextSlot");
  const minSlot = Number(rawSlot ?? 0);
  if (rawSlot !== null && (!/^[1-9]\d*$/.test(rawSlot) || !Number.isSafeInteger(minSlot))) {
    return NextResponse.json({ error: "Invalid minimum slot" }, { status: 400, headers: NO_STORE_HEADERS });
  }
  const rawInput = (request.nextUrl.searchParams.get("address") || "").trim();

  if (!rawInput) {
    return NextResponse.json(
      { error: "Valid base58 Solana wallet address or .sol domain is required" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  let resolvedAddress = rawInput;
  let snsDomain: string | undefined;

  if (!isValidSolanaPubkey(rawInput)) {
    if (isValidSolDomain(rawInput)) {
      let resolved: string | null;
      try {
        resolved = await resolveSolDomainOnChain(rawInput);
      } catch {
        return NextResponse.json({ error: "Solana domain lookup unavailable" }, {
          status: 502, headers: NO_STORE_HEADERS,
        });
      }
      if (!resolved) {
        return NextResponse.json(
          { error: `Could not resolve Solana domain "${rawInput}"` },
          { status: 404, headers: NO_STORE_HEADERS }
        );
      }
      resolvedAddress = resolved;
      snsDomain = rawInput.toLowerCase();
    } else {
      return NextResponse.json(
        { error: "Valid base58 Solana wallet address or .sol domain is required" },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }
  }

  if (request.signal.aborted) return new Response(null, { status: 499, headers: NO_STORE_HEADERS });
  try {
    const portfolio = await fetchSolanaWalletPortfolio(resolvedAddress, minSlot);
    return NextResponse.json(
      snsDomain ? { ...portfolio, snsDomain } : portfolio,
      { headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    return NextResponse.json(
      {
        error: sanitizeUpstreamError(err, "Failed to fetch Solana wallet portfolio"),
      },
      { status: 502, headers: NO_STORE_HEADERS }
    );
  }
}
