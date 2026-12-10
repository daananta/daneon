import { NextRequest, NextResponse } from "next/server";
import {
  extractInvokedProgramIdsFromLogs,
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
import { PROTOCOL_PROGRAM_IDS } from "@/lib/protocol-simulate";
import {
  checkRateLimit,
  getClientIp,
  readJsonBodyWithLimit,
} from "@/lib/rate-limit";
import { normalizeJupiterPriceImpactPct } from "@/lib/solana-onchain";

export type { JupiterSimulateResponse };
export const maxDuration = 60;

const JUPITER_V6_PROGRAM_ID = PROTOCOL_PROGRAM_IDS.jupiter.programId;

type JupiterSimulateRouteResponse = JupiterSimulateResponse & {
  programIdsInvoked: string[];
  targetProgramInvoked: boolean;
};

const JUPITER_QUOTE_URL = "https://lite-api.jup.ag/swap/v1/quote";
const JUPITER_SWAP_URL = "https://lite-api.jup.ag/swap/v1/swap";
const JUPITER_TIMEOUT_MS = 5_000;
const JUPITER_MAX_ATTEMPTS = 2;
const RPC_SIMULATE_TIMEOUT_MS = 5_000;
const UPSTREAM_TIMEOUT_MESSAGE = "Solana RPC / Jupiter upstream timed out";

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

const ABORT_OR_TIMEOUT_RE =
  /this operation was aborted|the operation was aborted|aborterror|timeout(?:error)?|timed?\s*out/i;

function isAbortOrTimeoutError(err: unknown): boolean {
  if (!err) return false;
  if (typeof err === "object" && "name" in err) {
    const name = String((err as { name?: unknown }).name ?? "");
    if (name === "AbortError" || name === "TimeoutError") return true;
  }
  if (err instanceof Error) {
    return ABORT_OR_TIMEOUT_RE.test(err.message);
  }
  if (typeof err === "string") {
    return ABORT_OR_TIMEOUT_RE.test(err);
  }
  return false;
}

function sanitizeUpstreamText(
  raw: string | null | undefined,
  fallback: string
): string {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!trimmed) return fallback;
  if (ABORT_OR_TIMEOUT_RE.test(trimmed)) {
    return UPSTREAM_TIMEOUT_MESSAGE;
  }
  return trimmed;
}

function sanitizeUpstreamError(err: unknown, fallback: string): string {
  if (isAbortOrTimeoutError(err)) {
    return UPSTREAM_TIMEOUT_MESSAGE;
  }
  if (err instanceof Error) {
    return sanitizeUpstreamText(err.message, fallback);
  }
  if (typeof err === "string") {
    return sanitizeUpstreamText(err, fallback);
  }
  return fallback;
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

async function fetchWithRetryTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  maxAttempts = JUPITER_MAX_ATTEMPTS
): Promise<Response> {
  let lastError: unknown = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const res = await fetchWithTimeout(url, init, timeoutMs);
      const isRetryableStatus = res.status === 429 || res.status >= 500;
      if (!isRetryableStatus || attempt >= maxAttempts) {
        return res;
      }
      try {
        await res.body?.cancel();
      } catch {
        // Ignore stream cancellation errors before retry
      }
    } catch (err) {
      lastError = err;
      if (attempt >= maxAttempts) {
        if (isAbortOrTimeoutError(err)) {
          throw new Error(UPSTREAM_TIMEOUT_MESSAGE);
        }
        throw err;
      }
    }

    const jitterMs = 200 + Math.floor(Math.random() * 100);
    await new Promise((resolve) => setTimeout(resolve, jitterMs));
  }

  if (isAbortOrTimeoutError(lastError)) {
    throw new Error(UPSTREAM_TIMEOUT_MESSAGE);
  }
  throw lastError instanceof Error
    ? lastError
    : new Error(UPSTREAM_TIMEOUT_MESSAGE);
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

  const bodyRes = await readJsonBodyWithLimit(request, 65_536);
  if (!bodyRes.ok) {
    return NextResponse.json(
      { error: bodyRes.error },
      { status: bodyRes.status, headers: NO_STORE_HEADERS }
    );
  }
  const rawBody = bodyRes.data;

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

    const quoteRes = await fetchWithRetryTimeout(
      quoteUrl,
      {
        method: "GET",
        headers: { Accept: "application/json" },
      },
      JUPITER_TIMEOUT_MS,
      JUPITER_MAX_ATTEMPTS
    );

    const quoteJson = (await quoteRes
      .json()
      .catch(() => ({}))) as RawJupiterQuote;
    if (!quoteRes.ok || !quoteJson?.outAmount) {
      const errMsg = sanitizeUpstreamText(
        quoteJson?.error,
        `Jupiter quote unavailable (HTTP ${quoteRes.status})`
      );
      const payload: JupiterSimulateRouteResponse = {
        ok: false,
        rpcErr: { jupiterQuoteError: errMsg },
        errSummary: errMsg,
        slot: null,
        unitsConsumed: null,
        logs: [],
        programsInvoked: [],
        programIdsInvoked: [],
        targetProgramInvoked: false,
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

    const swapRes = await fetchWithRetryTimeout(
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
      JUPITER_TIMEOUT_MS,
      JUPITER_MAX_ATTEMPTS
    );

    const swapJson = (await swapRes
      .json()
      .catch(() => ({}))) as RawJupiterSwapResponse;
    if (!swapRes.ok || typeof swapJson?.swapTransaction !== "string") {
      const errMsg = sanitizeUpstreamText(
        swapJson?.error,
        `Jupiter swap transaction build failed (HTTP ${swapRes.status})`
      );
      const payload: JupiterSimulateRouteResponse = {
        ok: false,
        rpcErr: { jupiterSwapError: errMsg },
        errSummary: errMsg,
        slot: null,
        unitsConsumed: null,
        logs: [],
        programsInvoked: [],
        programIdsInvoked: [],
        targetProgramInvoked: false,
        outAmount,
        priceImpactPct,
        routeLabels,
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

        const rpcJson = (await rpcRes
          .json()
          .catch(() => null)) as RawRpcSimulateResponse | null;
        if (!rpcJson) {
          lastRpcError = `${rpcLabel} returned malformed simulation JSON`;
          continue;
        }
        if (rpcJson.error && !rpcJson.result?.value) {
          lastRpcError = sanitizeUpstreamText(
            rpcJson.error.message,
            `${rpcLabel} RPC error (${rpcJson.error.code ?? "unknown"})`
          );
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
        const programIdsInvoked = extractInvokedProgramIdsFromLogs(fullLogs);
        const targetProgramInvoked = programIdsInvoked.includes(
          JUPITER_V6_PROGRAM_ID
        );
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

        // MEDIUM-1: Strictly gate `signerBalanceLimited = true` on verified Jupiter v6 CPI invocation.
        const signerBalanceLimited =
          rpcErr !== null &&
          simulationMode === "public-dry-run" &&
          targetProgramInvoked &&
          isPublicDryRunSignerBalanceError(rpcErr, fullLogs, errSummary);

        const payload: JupiterSimulateRouteResponse = {
          ok: rpcErr === null,
          rpcErr,
          errSummary,
          slot,
          unitsConsumed,
          logs,
          programsInvoked,
          programIdsInvoked,
          targetProgramInvoked,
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
        if (isAbortOrTimeoutError(rpcErr)) {
          lastRpcError = UPSTREAM_TIMEOUT_MESSAGE;
        } else {
          const cleanRpcMsg = sanitizeUpstreamError(
            rpcErr,
            "RPC request failed"
          );
          lastRpcError =
            cleanRpcMsg === UPSTREAM_TIMEOUT_MESSAGE
              ? UPSTREAM_TIMEOUT_MESSAGE
              : `${rpcLabel}: ${cleanRpcMsg}`;
        }
      }
    }

    const sanitizedFallbackError = sanitizeUpstreamText(
      lastRpcError,
      UPSTREAM_TIMEOUT_MESSAGE
    );
    const fallbackFailure: JupiterSimulateRouteResponse = {
      ok: false,
      rpcErr: { rpcFailure: sanitizedFallbackError },
      errSummary: sanitizedFallbackError,
      slot: null,
      unitsConsumed: null,
      logs: [],
      programsInvoked: [],
      programIdsInvoked: [],
      targetProgramInvoked: false,
      outAmount,
      priceImpactPct,
      routeLabels,
      simulationMode,
      simulatedSigner,
      simulatedAmountRaw: amountRaw,
      isDownscaledDryRun: false,
      rpcEndpointLabel: lastRpcLabel,
      latencyMs: Math.max(1, Date.now() - startedAt),
      error: sanitizedFallbackError,
    };

    return NextResponse.json(fallbackFailure, {
      status: 502,
      headers: NO_STORE_HEADERS,
    });
  } catch (err) {
    const errMsg = sanitizeUpstreamError(
      err,
      "Solana transaction simulation request failed"
    );
    const payload: JupiterSimulateRouteResponse = {
      ok: false,
      rpcErr: { requestError: errMsg },
      errSummary: errMsg,
      slot: null,
      unitsConsumed: null,
      logs: [],
      programsInvoked: [],
      programIdsInvoked: [],
      targetProgramInvoked: false,
      outAmount,
      priceImpactPct,
      routeLabels,
      simulationMode,
      simulatedSigner,
      simulatedAmountRaw: amountRaw,
      isDownscaledDryRun: false,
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
