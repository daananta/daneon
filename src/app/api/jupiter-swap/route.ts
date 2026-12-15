import { sanitizeUpstreamError } from "@/lib/error-sanitize";
import { fetchWithJupiterKey } from "@/lib/jupiter-gateway";
import { NextRequest, NextResponse } from "next/server";
import { PublicKey } from "@solana/web3.js";
import { honorsMinimum, matchesExactIn, positiveAtoms } from "@/lib/swap-intent";
import { decodeSwapTransaction, verifySwapTransaction, wrappedSolAccount } from "@/lib/verify-swap-transaction";
import { PRIORITY_FEE_TIERS } from "@/lib/swap-utils";
import { canSignMainnet } from "@/lib/execution-policy";
import { z } from "zod";
import { getCoinGeckoApiConfig } from "@/lib/coingecko";
import {
  assertOnlyAllowedSigners,
  checkQuoteDriftExceeded,
  simulateVersionedTxBase64,
} from "@/lib/protocol-tx";
import { PROTOCOL_PROGRAM_IDS } from "@/lib/protocol-simulate";
import {
  checkRateLimit,
  getClientIp,
  readJsonBodyWithLimit,
  setBoundedMap,
} from "@/lib/rate-limit";
import {
  SOL_MINT,
  USDC_MINT,
  detectTokenImpersonation,
  evaluatePreTradeVerdict,
  fetchSolanaMintOnChainIntel,
  isCompleteMintOnChainIntel,
  normalizeJupiterPriceImpactPct,
} from "@/lib/solana-onchain";
import { isValidSolanaPubkey } from "@/lib/solana-wallet-client";

export const maxDuration = 30;

const NO_STORE_HEADERS = { "Cache-Control": "no-store, max-age=0" } as const;
const JUPITER_QUOTE_URL = "https://api.jup.ag/swap/v1/quote";
const JUPITER_SWAP_URL = "https://api.jup.ag/swap/v1/swap";
const REQUEST_TIMEOUT_MS = 8_000;
const TOKEN_SYMBOL_TIMEOUT_MS = 2_500;
const TOKEN_SYMBOL_CACHE_TTL_MS = 5 * 60_000;
const MISSING_SYMBOL_TTL_MS = 15_000;
const MAX_SWAP_BODY_BYTES = 32_768;

const tokenSymbolCache = new Map<
  string,
  { symbol: string | null; expiresAt: number }
>();

const JupiterSwapRequestSchema = z.object({
  inputMint: z.string().trim().refine(isValidSolanaPubkey, "Invalid inputMint"),
  outputMint: z
    .string()
    .trim()
    .refine(isValidSolanaPubkey, "Invalid outputMint"),
  amountRaw: z
    .union([
      z
        .string()
        .trim()
        .max(30, "amountRaw must be at most 30 digits")
        .regex(/^\d+$/, "amountRaw must be a positive integer string"),
      z.number().int().positive(),
    ])
    .transform((v) => String(v))
    .refine((v) => v.length <= 30, "amountRaw must be at most 30 digits"),
  slippageBps: z.number().int().min(1).max(5000).optional().default(50),
  priorityFeeTier: z.enum(["auto", "fast", "turbo"]).optional().default("auto"),
  jitoMev: z.boolean().optional().default(false),
  userPublicKey: z
    .string()
    .trim()
    .refine(isValidSolanaPubkey, "Invalid userPublicKey"),
  outputSymbol: z.string().trim().max(32).optional(),
  riskOverrideConfirmed: z.boolean().optional().default(false),
  expectedOutAmountRaw: z.string().optional(),
  minimumOutAmountRaw: z.string().optional(),
});

interface RawJupiterQuote {
  inputMint?: string;
  outputMint?: string;
  inAmount?: string;
  otherAmountThreshold?: string;
  slippageBps?: number;
  swapMode?: string;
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
  lastValidBlockHeight?: number;
  error?: string;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = REQUEST_TIMEOUT_MS
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchWithJupiterKey(url, {
      ...init,
      signal: controller.signal,
      cache: "no-store",
    });
  } finally {
    clearTimeout(timer);
  }
}

function sanitizeSwapErrorMessage(raw: unknown, fallback: string): string {
  return sanitizeUpstreamError(raw, fallback, "Jupiter swap request timed out");
}

async function resolveOnChainTokenSymbol(mint: string): Promise<string | null> {
  const cached = tokenSymbolCache.get(mint);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.symbol;
  }

  const cgCfg = getCoinGeckoApiConfig();
  const path = `/networks/solana/tokens/${encodeURIComponent(mint)}/info`;
  const endpoints: Array<{ url: string; headers: Record<string, string> }> = [];
  if (cgCfg.tierMode === "pro") {
    endpoints.push({
      url: `${cgCfg.onchainBaseUrl}${path}`,
      headers: cgCfg.onchainHeaders,
    });
  }
  endpoints.push({
    url: `https://api.geckoterminal.com/api/v2${path}`,
    headers: { Accept: "application/json;version=20230302" },
  });

  for (const endpoint of endpoints) {
    try {
      const res = await fetchWithTimeout(
        endpoint.url,
        { method: "GET", headers: endpoint.headers },
        TOKEN_SYMBOL_TIMEOUT_MS
      );
      if (!res.ok) continue;
      const json = (await res.json().catch(() => null)) as {
        data?: { attributes?: { address?: string; symbol?: string | null } };
      } | null;
      const attrs = json?.data?.attributes;
      if (attrs?.address !== mint || typeof attrs.symbol !== "string") continue;
      const cleanSym = attrs.symbol.trim().slice(0, 32);
      if (!cleanSym) continue;
      setBoundedMap(
        tokenSymbolCache,
        mint,
        { symbol: cleanSym, expiresAt: Date.now() + TOKEN_SYMBOL_CACHE_TTL_MS },
        200
      );
      return cleanSym;
    } catch {
      // Try next endpoint cleanly
    }
  }

  // A concurrent lookup may have verified the same mint while we waited for fallback.
  const latest = tokenSymbolCache.get(mint);
  if (latest && latest.expiresAt > Date.now()) return latest.symbol;
  setBoundedMap(tokenSymbolCache, mint, { symbol: null, expiresAt: Date.now() + MISSING_SYMBOL_TTL_MS }, 200);
  return null;
}

export async function POST(request: NextRequest) {
  const clientIp = getClientIp(request);
  const rl = checkRateLimit(`jupiter-swap:${clientIp}`, {
    limit: 30,
    windowMs: 60_000,
  });
  if (!rl.ok) {
    return NextResponse.json(
      { error: "Too many swap build requests. Please wait a moment." },
      {
        status: 429,
        headers: {
          ...NO_STORE_HEADERS,
          "Retry-After": String(rl.retryAfterSec),
        },
      }
    );
  }

  const bodyRes = await readJsonBodyWithLimit(request, MAX_SWAP_BODY_BYTES);
  if (!bodyRes.ok) {
    return NextResponse.json(
      { error: bodyRes.error },
      { status: bodyRes.status, headers: NO_STORE_HEADERS }
    );
  }
  const rawBody = bodyRes.data;

  const parsed = JupiterSwapRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Invalid Jupiter swap parameters",
        details: parsed.error.issues.map((i) => i.message),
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
    outputSymbol,
    riskOverrideConfirmed,
    expectedOutAmountRaw,
    minimumOutAmountRaw,
  } = parsed.data;

  if (inputMint === outputMint) {
    return NextResponse.json(
      { error: "inputMint and outputMint must differ" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  // Server-side Pre-Swap Danger Gate for client-supplied impersonator / homograph symbols
  // (runs before network calls; server-resolved on-chain symbol is also verified in step 1b)
  if (outputSymbol) {
    const imp = detectTokenImpersonation(outputSymbol, outputMint);
    if (imp.isHomograph || imp.isFakeCanonical) {
      return NextResponse.json(
        {
          error:
            imp.reasonEn ||
            `Blocked high-risk token impersonating ${imp.normalizedSymbol}.`,
          code: "DANGER_RISK_CONFIRM_REQUIRED",
        },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }
  }

  if (!canSignMainnet("terminal", "jupiter") || riskOverrideConfirmed) {
    return NextResponse.json(
      { error: "Live risk checks cannot be overridden.", code: "RISK_OVERRIDE_DISABLED" },
      { status: 403, headers: NO_STORE_HEADERS }
    );
  }
  if (jitoMev) {
    return NextResponse.json(
      { error: "Tip transfers are simulation-only. Turn off Jito tip to sign.", code: "TIP_DISABLED" },
      { status: 403, headers: NO_STORE_HEADERS }
    );
  }
  if (!positiveAtoms(amountRaw) || !positiveAtoms(expectedOutAmountRaw) || !positiveAtoms(minimumOutAmountRaw) ||
      !honorsMinimum(expectedOutAmountRaw, minimumOutAmountRaw, slippageBps)) {
    return NextResponse.json(
      { error: "A valid exact input and displayed minimum output are required.", code: "QUOTE_REQUIRED" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  try {
    // /swap uses the encoded outAmount and slippage, not the quoted
    // otherAmountThreshold. Round down the allowed bps for tiny atom amounts.
    const expected = BigInt(expectedOutAmountRaw);
    const requestBps = Math.min(slippageBps, Number(
      (expected - BigInt(minimumOutAmountRaw)) * BigInt(10_000) / expected
    ));
    if (requestBps < 1) {
      return NextResponse.json({ code: "QUOTE_TOO_SMALL", error: "Too few output units for this slippage." },
        { status: 422, headers: NO_STORE_HEADERS });
    }
    // 1. Fetch fresh unsigned route quote from Jupiter v1
    const quoteUrl = `${JUPITER_QUOTE_URL}?inputMint=${encodeURIComponent(
      inputMint
    )}&outputMint=${encodeURIComponent(outputMint)}&amount=${encodeURIComponent(
      amountRaw
    )}&slippageBps=${requestBps}&instructionVersion=V1&asLegacyTransaction=true`;

    const quoteRes = await fetchWithTimeout(quoteUrl, {
      method: "GET",
      headers: { Accept: "application/json" },
    });

    const quoteJson = (await quoteRes.json().catch(() => null)) as RawJupiterQuote | null;
    if (!quoteRes.ok || !quoteJson?.outAmount) {
      return NextResponse.json(
        {
          error: sanitizeSwapErrorMessage(
            quoteJson?.error,
            `Jupiter quote unavailable (HTTP ${quoteRes.status})`
          ),
        },
        { status: 502, headers: NO_STORE_HEADERS }
      );
    }

    // 1a. Zero-TOCTOU drift check against previously simulated quote
    if (expectedOutAmountRaw) {
      const drift = checkQuoteDriftExceeded({
        expectedOutAmountRaw,
        liveOutAmountRaw: String(quoteJson.outAmount),
        slippageBps,
      });
      if (drift.drifted) {
        return NextResponse.json(
          {
            error: `Live Jupiter quote drifted -${(drift.dropBps / 100).toFixed(2)}% below simulated output (limit ${(drift.maxAllowedBps / 100).toFixed(2)}%) — aborted before wallet signing.`,
            code: "QUOTE_DRIFT_EXCEEDED",
            outAmount: String(quoteJson.outAmount),
            dropBps: drift.dropBps,
          },
          { status: 409, headers: NO_STORE_HEADERS }
        );
      }
    }

    if (!matchesExactIn(quoteJson, { ...parsed.data, slippageBps: requestBps }, minimumOutAmountRaw)) {
      return NextResponse.json(
        { code: "QUOTE_INTENT_MISMATCH", error: "The route changed or fell below the displayed minimum. Review a fresh quote." },
        { status: 409, headers: NO_STORE_HEADERS }
      );
    }
    const impactPct = normalizeJupiterPriceImpactPct(quoteJson.priceImpactPct);
    if (impactPct === null || impactPct >= 10) {
      return NextResponse.json(
        { code: "PRICE_IMPACT_BLOCKED", error: "Live price impact is missing, invalid or ≥10%." },
        { status: 422, headers: NO_STORE_HEADERS }
      );
    }
    const isSafeExitTarget = outputMint === USDC_MINT || outputMint === SOL_MINT;
    if (!isSafeExitTarget) {
      const [onChain, resolvedSymbol] = await Promise.all([
        fetchSolanaMintOnChainIntel(outputMint).catch(() => null),
        resolveOnChainTokenSymbol(outputMint).catch(() => null),
      ]);

      if (!resolvedSymbol) {
        return NextResponse.json(
          {
            error:
              "Token identity or on-chain verification unavailable. Retry later.",
            code: "SAFETY_GATE_UNAVAILABLE",
          },
          { status: 503, headers: NO_STORE_HEADERS }
        );
      }

      // Check token impersonation against BOTH client outputSymbol and server-resolved token symbol
      const symbolsToVerify = Array.from(
        new Set(
          [outputSymbol, resolvedSymbol].filter(
            (s): s is string => typeof s === "string" && s.trim().length > 0
          )
        )
      );
      for (const candidateSymbol of symbolsToVerify) {
        const imp = detectTokenImpersonation(candidateSymbol, outputMint);
        if (imp.isHomograph || imp.isFakeCanonical) {
          return NextResponse.json(
            {
              error:
                imp.reasonEn ||
                `Blocked high-risk token impersonating ${imp.normalizedSymbol}.`,
              code: "DANGER_RISK_CONFIRM_REQUIRED",
            },
            { status: 403, headers: NO_STORE_HEADERS }
          );
        }
      }

      // Fail closed when on-chain RPC safety verification is unavailable or incomplete
      if (!isCompleteMintOnChainIntel(onChain)) {
        return NextResponse.json(
          {
            error:
              "Token identity or on-chain verification unavailable. Retry later.",
            code: "SAFETY_GATE_UNAVAILABLE",
          },
          { status: 503, headers: NO_STORE_HEADERS }
        );
      }

      const verdict = evaluatePreTradeVerdict({
        baseMint: outputMint,
        baseSymbol: resolvedSymbol || outputSymbol,
        mintAuthorityActive: Boolean(onChain.mintAuthority),
        freezeAuthorityActive: Boolean(onChain.freezeAuthority),
        isToken2022: onChain.tokenProgram === "token-2022",
        hasPermanentDelegate: Boolean(
          onChain.extensions.permanentDelegate ?? onChain.permanentDelegate
        ),
        transferFeeBps:
          onChain.transferFeeBps ??
          onChain.transferFeeBasisPoints ??
          onChain.extensions.transferFeeConfig?.transferFeeBasisPoints ??
          0,
        hasTransferHook: Boolean(onChain.extensions.transferHook?.programId),
        hasTransferHookAuthority: Boolean(
          !onChain.extensions.transferHook?.programId &&
            onChain.extensions.transferHook?.authority
        ),
        isPaused: Boolean(onChain.extensions.pausableConfig?.paused),
        defaultAccountStateFrozen:
          onChain.extensions.defaultAccountState?.toLowerCase() === "frozen",
        hasMintCloseAuthority: Boolean(
          onChain.extensions.mintCloseAuthority ?? onChain.mintCloseAuthority
        ),
        top10Pct: onChain.top10SupplyPct ?? null,
        jupiterImpactPct: impactPct,
      });
      if (verdict.level === "danger") {
        const failedLabels = verdict.checks
          .filter((c) => c.status === "fail")
          .map((c) => c.detailEn)
          .slice(0, 2)
          .join("; ");
        return NextResponse.json(
          {
            error:
              failedLabels ||
              `Blocked high-risk swap (${impactPct.toFixed(2)}% price impact).`,
            code: "DANGER_RISK_CONFIRM_REQUIRED",
            priceImpactPct: impactPct,
            verdict,
          },
          { status: 422, headers: NO_STORE_HEADERS }
        );
      }
    }

    // 2. Build unsigned VersionedTransaction via Jupiter Swap API (never touches private keys)
    const prioritizationFeeLamports = {
      priorityLevelWithMaxLamports: {
        maxLamports: PRIORITY_FEE_TIERS.find(t => t.id === priorityFeeTier)!.maxLamports,
        priorityLevel: priorityFeeTier === "turbo" ? "veryHigh" : priorityFeeTier === "fast" ? "high" : "medium",
        global: false,
      },
    };

    const swapRes = await fetchWithTimeout(JUPITER_SWAP_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        quoteResponse: quoteJson,
        userPublicKey,
        // Require static keys for independent instruction verification in the wallet UI.
        asLegacyTransaction: true,
        wrapAndUnwrapSol: true,
        dynamicComputeUnitLimit: true,
        prioritizationFeeLamports,
      }),
    });

    const swapJson = (await swapRes.json().catch(() => null)) as RawJupiterSwapResponse | null;
    if (!swapRes.ok || typeof swapJson?.swapTransaction !== "string") {
      return NextResponse.json(
        {
          error: sanitizeSwapErrorMessage(
            swapJson?.error,
            `Jupiter swap transaction build failed (HTTP ${swapRes.status})`
          ),
        },
        { status: 502, headers: NO_STORE_HEADERS }
      );
    }

    if (!Number.isSafeInteger(swapJson.lastValidBlockHeight) || !swapJson.lastValidBlockHeight ||
        swapJson.lastValidBlockHeight <= 0) {
      return NextResponse.json({ code: "MISSING_EXPIRY", error: "Invalid swap blockhash expiry." },
        { status: 502, headers: NO_STORE_HEADERS });
    }

    // 2b. Verify deserializable VersionedTransaction and strict signer/feePayer invariant
    try {
      const swapTx = decodeSwapTransaction(
        Buffer.from(swapJson.swapTransaction, "base64")
      );
      assertOnlyAllowedSigners(
        swapTx,
        [new PublicKey(userPublicKey)],
        "jupiter:swap"
      );
      if (!verifySwapTransaction(swapTx, {
        wallet: userPublicKey, inputMint, outputMint, amountRaw, slippageBps: requestBps,
        quotedOut: quoteJson.outAmount, minimumOut: minimumOutAmountRaw, priorityFeeTier,
      })) {
        return NextResponse.json({
          code: "UNSUPPORTED_SWAP_INSTRUCTIONS",
          error: "Cannot verify this route's accounts, amounts or fees. Signing is blocked.",
        }, { status: 422, headers: NO_STORE_HEADERS });
      }
    } catch (signerErr) {
      return NextResponse.json(
        {
          error: sanitizeSwapErrorMessage(
            signerErr,
            "Upstream Jupiter swapTransaction failed signer verification"
          ),
          code: "UNEXPECTED_SIGNER",
        },
        { status: 502, headers: NO_STORE_HEADERS }
      );
    }

    const routeLabels = Array.from(
      new Set(
        (quoteJson.routePlan ?? [])
          .map((hop) => hop?.swapInfo?.label?.trim())
          .filter((label): label is string => Boolean(label))
      )
    );

    // Simulate the original blockhash. A fresh blockhash on the RPC node
    // would mask expiry of the payload actually handed to the wallet.
    const simulation = await simulateVersionedTxBase64({
      txBase64: swapJson.swapTransaction,
      targetProgramId: PROTOCOL_PROGRAM_IDS.jupiter.programId,
      dryRunMode: false,
      signing: {
        lastValidBlockHeight: swapJson.lastValidBlockHeight,
        wrappedSolAccount: [inputMint, outputMint].includes(SOL_MINT) ? wrappedSolAccount(userPublicKey) : undefined,
      },
    });
    if (
      !simulation.ok ||
      simulation.rpcErr !== null ||
      !simulation.targetProgramInvoked
    ) {
      return NextResponse.json(
        {
          error: sanitizeSwapErrorMessage(
            simulation.errSummary,
            "Exact-transaction Mainnet preflight simulation failed — wallet signing blocked."
          ),
          code: "SIMULATION_FAILED",
          simulation,
          outAmount: String(quoteJson.outAmount),
          priceImpactPct: impactPct,
          routeLabels,
        },
        { status: 422, headers: NO_STORE_HEADERS }
      );
    }

    return NextResponse.json(
      {
        swapTransaction: swapJson.swapTransaction,
        lastValidBlockHeight: swapJson.lastValidBlockHeight,
        outAmount: String(quoteJson.outAmount),
        otherAmountThreshold: quoteJson.otherAmountThreshold,
        priceImpactPct: impactPct,
        routeLabels,
        simulation,
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    return NextResponse.json(
      {
        error: sanitizeSwapErrorMessage(
          err,
          "Jupiter swap builder request failed"
        ),
      },
      { status: 502, headers: NO_STORE_HEADERS }
    );
  }
}
