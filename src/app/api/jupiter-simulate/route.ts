import { NextRequest, NextResponse } from "next/server";
import {
  extractInvokedProgramsFromLogs,
  JupiterSimulateRequestSchema,
  MAX_SIMULATION_LOG_LINES,
  PUBLIC_DRY_RUN_SIGNER,
  resolveSolanaRpcCandidates,
  sanitizeRpcEndpointLabel,
  summarizeSimulationError,
  type JupiterSimulateResponse,
  type JupiterSimulationMode,
} from "@/lib/jupiter-simulate";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { normalizeJupiterPriceImpactPct } from "@/lib/solana-onchain";

export type { JupiterSimulateResponse };
export const maxDuration = 60;

const JUPITER_QUOTE_URL = "https://lite-api.jup.ag/swap/v1/quote";
const JUPITER_SWAP_URL = "https://lite-api.jup.ag/swap/v1/swap";
const JUPITER_TIMEOUT_MS = 8_000;
const RPC_SIMULATE_TIMEOUT_MS = 7_500;

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
} as const;

interface RawJupiterQuote {
  outAmount?: string;
  priceImpactPct?: string | number;
  routePlan?: Array<{
    swapInfo?: {
      label?: string;
    };
  }>;
  error?: string;
}

interface RawJupiterSwapResponse {
  swapTransaction?: string;
  error?: string;
}

interface RawRpcSimulateResponse {
  result?: {
    context?: {
      slot?: number;
    };
    value?: {
      err?: unknown;
      logs?: string[] | null;
      unitsConsumed?: number | null;
    };
  };
  error?: {
    code?: number;
    message?: string;
  };
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
      cache: "no-store",
    });
  } finally {
    clearTimeout(timer);
  }
}

function isPublicDryRunSignerBalanceError(
  rpcErr: unknown,
  logs: ReadonlyArray<string>,
  errSummary: string | null
): boolean {
  if (!rpcErr) return false;
  if (typeof rpcErr === "string" && /InsufficientFunds|AccountNotFound/i.test(rpcErr)) {
    return true;
  }
  if (typeof rpcErr === "object" && rpcErr !== null) {
    const rec = rpcErr as Record<string, unknown>;
    if (Array.isArray(rec.InstructionError)) {
      const detail = rec.InstructionError[1];
      if (typeof detail === "string" && /InsufficientFunds|AccountNotFound/i.test(detail)) {
        return true;
      }
      if (typeof detail === "object" && detail !== null) {
        const custom = (detail as Record<string, unknown>).Custom;
        // SPL Token InsufficientFunds (1), Anchor AccountNotInitialized (3012), Jupiter/SPL balance shortage (6024/6025)
        if (custom === 1 || custom === 3012 || custom === 6024) {
          return true;
        }
      }
    }
  }
  if (
    errSummary &&
    /InsufficientFunds|AccountNotFound|AccountNotInitialized|0x1\b|6024|3012/i.test(errSummary)
  ) {
    return true;
  }
  return logs.some((line) =>
    /insufficient\s+(funds|lamports)|account\s+not\s+found|AccountNotInitialized/i.test(line)
  );
}

export async function POST(request: NextRequest) {
  const startedAt = Date.now();

  const clientIp = getClientIp(request);
  const rl = checkRateLimit(`jupiter-simulate:${clientIp}`, {
    limit: 40,
    windowMs: 60_000,
  });
  if (!rl.ok) {
    return NextResponse.json(
      { error: "Too many simulation requests. Please wait a moment." },
      {
        status: 429,
        headers: {
          ...NO_STORE_HEADERS,
          "Retry-After": String(rl.retryAfterSec),
        },
      }
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const parsed = JupiterSimulateRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Invalid Jupiter simulation parameters",
        details: parsed.error.issues.map((issue) => issue.message),
      },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const {
    inputMint,
    outputMint,
    amountRaw,
    slippageBps,
    priorityFeeTier,
    jitoMev,
    userPublicKey,
  } = parsed.data;

  const simulationMode: JupiterSimulationMode = userPublicKey
    ? "connected-wallet"
    : "public-dry-run";
  const simulatedSigner = userPublicKey ?? PUBLIC_DRY_RUN_SIGNER;

  let outAmount: string | null = null;
  let priceImpactPct: number | null = null;
  let routeLabels: string[] = [];

  try {
    // Step 1a: Fetch live unsigned quote from Jupiter v1 for the EXACT full requested order size
    // (never silently downscale large orders to $50 — full-size route, CU & slippage must be simulated honestly)
    const quoteUrl = `${JUPITER_QUOTE_URL}?inputMint=${encodeURIComponent(
      inputMint
    )}&outputMint=${encodeURIComponent(outputMint)}&amount=${encodeURIComponent(
      amountRaw
    )}&slippageBps=${slippageBps}`;

    const quoteRes = await fetchWithTimeout(
      quoteUrl,
      {
        method: "GET",
        headers: { Accept: "application/json" },
      },
      JUPITER_TIMEOUT_MS
    );

    const quoteJson = (await quoteRes.json()) as RawJupiterQuote;
    if (!quoteRes.ok || !quoteJson?.outAmount) {
      const errMsg =
        quoteJson?.error ||
        `Jupiter quote unavailable (HTTP ${quoteRes.status})`;
      const payload: JupiterSimulateResponse = {
        ok: false,
        rpcErr: { jupiterQuoteError: errMsg },
        errSummary: errMsg,
        slot: null,
        unitsConsumed: null,
        logs: [],
        programsInvoked: [],
        outAmount: null,
        priceImpactPct: null,
        routeLabels: [],
        simulationMode,
        simulatedSigner,
        simulatedAmountRaw: amountRaw,
        isDownscaledDryRun: false,
        rpcEndpointLabel: "lite-api.jup.ag",
        latencyMs: Math.max(1, Date.now() - startedAt),
        error: errMsg,
      };
      return NextResponse.json(payload, {
        status: 502,
        headers: NO_STORE_HEADERS,
      });
    }

    outAmount = String(quoteJson.outAmount);
    priceImpactPct = normalizeJupiterPriceImpactPct(quoteJson.priceImpactPct);
    routeLabels = Array.from(
      new Set(
        (quoteJson.routePlan ?? [])
          .map((hop) => hop?.swapInfo?.label?.trim())
          .filter((label): label is string => Boolean(label))
      )
    );

    // Step 1b: Build real unsigned VersionedTransaction via Jupiter Swap v1 for the exact full quote
    const prioritizationFeeLamports = jitoMev
      ? {
          jitoTipLamports:
            priorityFeeTier === "turbo"
              ? 1_000_000
              : priorityFeeTier === "fast"
                ? 300_000
                : 100_000,
        }
      : priorityFeeTier === "turbo"
        ? {
            priorityLevelWithMaxLamports: {
              maxLamports: 2_000_000,
              priorityLevel: "veryHigh",
              global: false,
            },
          }
        : priorityFeeTier === "fast"
          ? {
              priorityLevelWithMaxLamports: {
                maxLamports: 500_000,
                priorityLevel: "high",
                global: false,
              },
            }
          : "auto";

    const swapRes = await fetchWithTimeout(
      JUPITER_SWAP_URL,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          quoteResponse: quoteJson,
          userPublicKey: simulatedSigner,
          wrapAndUnwrapSol: true,
          dynamicComputeUnitLimit: true,
          prioritizationFeeLamports,
        }),
      },
      JUPITER_TIMEOUT_MS
    );

    const swapJson = (await swapRes.json()) as RawJupiterSwapResponse;
    if (!swapRes.ok || typeof swapJson?.swapTransaction !== "string") {
      const errMsg =
        swapJson?.error ||
        `Jupiter swap transaction build failed (HTTP ${swapRes.status})`;
      const payload: JupiterSimulateResponse = {
        ok: false,
        rpcErr: { jupiterSwapError: errMsg },
        errSummary: errMsg,
        slot: null,
        unitsConsumed: null,
        logs: [],
        programsInvoked: [],
        outAmount,
        priceImpactPct,
        routeLabels,
        simulationMode,
        simulatedSigner,
        rpcEndpointLabel: "lite-api.jup.ag",
        latencyMs: Math.max(1, Date.now() - startedAt),
        error: errMsg,
      };
      return NextResponse.json(payload, {
        status: 502,
        headers: NO_STORE_HEADERS,
      });
    }

    // Step 2: Execute real Solana Mainnet `simulateTransaction` with multi-RPC fallback
    const rpcCandidates = resolveSolanaRpcCandidates(process.env.SOLANA_RPC_URL);
    let lastRpcError = "All Solana Mainnet RPC endpoints failed to simulate transaction";
    let lastRpcLabel =
      rpcCandidates.length > 0
        ? sanitizeRpcEndpointLabel(rpcCandidates[0])
        : "solana-rpc";

    for (const rpcUrl of rpcCandidates) {
      const rpcLabel = sanitizeRpcEndpointLabel(rpcUrl);
      lastRpcLabel = rpcLabel;

      try {
        const rpcRes = await fetchWithTimeout(
          rpcUrl,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json",
            },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "simulateTransaction",
              params: [
                swapJson.swapTransaction,
                {
                  encoding: "base64",
                  sigVerify: false,
                  replaceRecentBlockhash: true,
                  commitment: "processed",
                },
              ],
            }),
          },
          RPC_SIMULATE_TIMEOUT_MS
        );

        if (rpcRes.status === 429 || rpcRes.status >= 500 || !rpcRes.ok) {
          lastRpcError = `${rpcLabel} returned HTTP ${rpcRes.status}`;
          continue;
        }

        const rpcJson = (await rpcRes.json()) as RawRpcSimulateResponse;
        if (rpcJson.error && !rpcJson.result?.value) {
          lastRpcError =
            rpcJson.error.message ||
            `${rpcLabel} RPC error (${rpcJson.error.code ?? "unknown"})`;
          continue;
        }

        const value = rpcJson.result?.value;
        if (!value) {
          lastRpcError = `${rpcLabel} returned an empty simulation payload`;
          continue;
        }

        const fullLogs = Array.isArray(value.logs)
          ? value.logs.filter((line): line is string => typeof line === "string")
          : [];
        const logs = fullLogs.slice(0, MAX_SIMULATION_LOG_LINES);
        const programsInvoked = extractInvokedProgramsFromLogs(fullLogs);
        const rpcErr = value.err ?? null;
        const rawErrSummary = summarizeSimulationError(rpcErr, fullLogs);
        const errSummary =
          rawErrSummary &&
          /(?:6024|0x1788)/i.test(rawErrSummary) &&
          !/InsufficientFunds/i.test(rawErrSummary)
            ? `InsufficientFunds (6024 / 0x1788): ${rawErrSummary}`
            : rawErrSummary;
        const slot =
          typeof rpcJson.result?.context?.slot === "number"
            ? rpcJson.result.context.slot
            : null;
        const unitsConsumed =
          typeof value.unitsConsumed === "number" ? value.unitsConsumed : null;

        const signerBalanceLimited =
          rpcErr !== null &&
          simulationMode === "public-dry-run" &&
          isPublicDryRunSignerBalanceError(rpcErr, fullLogs, errSummary);

        const payload: JupiterSimulateResponse = {
          ok: rpcErr === null,
          rpcErr,
          errSummary,
          slot,
          unitsConsumed,
          logs,
          programsInvoked,
          outAmount,
          priceImpactPct,
          routeLabels,
          simulationMode,
          simulatedSigner,
          simulatedAmountRaw: amountRaw,
          isDownscaledDryRun: false,
          signerBalanceLimited,
          rpcEndpointLabel: rpcLabel,
          latencyMs: Math.max(1, Date.now() - startedAt),
        };

        return NextResponse.json(payload, {
          status: 200,
          headers: NO_STORE_HEADERS,
        });
      } catch (rpcErr) {
        lastRpcError =
          rpcErr instanceof Error
            ? `${rpcLabel}: ${rpcErr.message}`
            : `${rpcLabel}: RPC request failed`;
      }
    }

    const fallbackFailure: JupiterSimulateResponse = {
      ok: false,
      rpcErr: { rpcFailure: lastRpcError },
      errSummary: lastRpcError,
      slot: null,
      unitsConsumed: null,
      logs: [],
      programsInvoked: [],
      outAmount,
      priceImpactPct,
      routeLabels,
      simulationMode,
      simulatedSigner,
      rpcEndpointLabel: lastRpcLabel,
      latencyMs: Math.max(1, Date.now() - startedAt),
      error: lastRpcError,
    };

    return NextResponse.json(fallbackFailure, {
      status: 502,
      headers: NO_STORE_HEADERS,
    });
  } catch (err) {
    const errMsg =
      err instanceof Error
        ? err.message
        : "Solana transaction simulation request failed";
    const payload: JupiterSimulateResponse = {
      ok: false,
      rpcErr: { requestError: errMsg },
      errSummary: errMsg,
      slot: null,
      unitsConsumed: null,
      logs: [],
      programsInvoked: [],
      outAmount,
      priceImpactPct,
      routeLabels,
      simulationMode,
      simulatedSigner,
      rpcEndpointLabel: "solana-rpc",
      latencyMs: Math.max(1, Date.now() - startedAt),
      error: errMsg,
    };
    return NextResponse.json(payload, {
      status: 502,
      headers: NO_STORE_HEADERS,
    });
  }
}
