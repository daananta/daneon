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
import { normalizeJupiterPriceImpactPct } from "@/lib/solana-onchain";

export type { JupiterSimulateResponse };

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

export async function POST(request: NextRequest) {
  const startedAt = Date.now();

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

  const { inputMint, outputMint, amountRaw, slippageBps, userPublicKey } =
    parsed.data;

  const simulationMode: JupiterSimulationMode = userPublicKey
    ? "connected-wallet"
    : "public-dry-run";
  const simulatedSigner = userPublicKey ?? PUBLIC_DRY_RUN_SIGNER;

  let outAmount: string | null = null;
  let priceImpactPct: number | null = null;
  let routeLabels: string[] = [];

  try {
    // Step 1a: Fetch live unsigned quote from Jupiter v1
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

    // Step 1b: Build real unsigned VersionedTransaction via Jupiter Swap v1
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
          prioritizationFeeLamports: "auto",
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
        const errSummary = summarizeSimulationError(rpcErr, fullLogs);
        const slot =
          typeof rpcJson.result?.context?.slot === "number"
            ? rpcJson.result.context.slot
            : null;
        const unitsConsumed =
          typeof value.unitsConsumed === "number" ? value.unitsConsumed : null;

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
