import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import {
  SOL_MINT,
  USDC_MINT,
  detectTokenImpersonation,
  evaluatePreTradeVerdict,
  fetchSolanaMintOnChainIntel,
  normalizeJupiterPriceImpactPct,
} from "@/lib/solana-onchain";
import { isValidSolanaPubkey } from "@/lib/solana-wallet-client";

export const maxDuration = 30;

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;
const JUPITER_QUOTE_URL = "https://lite-api.jup.ag/swap/v1/quote";
const JUPITER_SWAP_URL = "https://lite-api.jup.ag/swap/v1/swap";
const REQUEST_TIMEOUT_MS = 8_000;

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
});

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
  lastValidBlockHeight?: number;
  error?: string;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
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

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body" },
      { status: 400 }
    );
  }

  const parsed = JupiterSwapRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Invalid Jupiter swap parameters",
        details: parsed.error.issues.map((i) => i.message),
      },
      { status: 400 }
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
  } = parsed.data;

  if (inputMint === outputMint) {
    return NextResponse.json(
      { error: "inputMint and outputMint must differ" },
      { status: 400 }
    );
  }

  // Server-side Pre-Swap Danger Gate for impersonator / homograph tokens unless explicitly confirmed
  if (outputSymbol && !riskOverrideConfirmed) {
    const imp = detectTokenImpersonation(outputSymbol, outputMint);
    if (imp.isHomograph || imp.isFakeCanonical) {
      return NextResponse.json(
        {
          error:
            imp.reasonEn ||
            `Blocked high-risk token impersonating ${imp.normalizedSymbol}. Pass riskOverrideConfirmed: true to override.`,
          code: "DANGER_RISK_CONFIRM_REQUIRED",
        },
        { status: 403 }
      );
    }
  }

  try {
    if (BigInt(amountRaw) <= BigInt(0)) {
      return NextResponse.json(
        { error: "amountRaw must be greater than zero" },
        { status: 400 }
      );
    }
  } catch {
    return NextResponse.json({ error: "Invalid amountRaw" }, { status: 400 });
  }

  try {
    // 1. Fetch fresh unsigned route quote from Jupiter v1
    const quoteUrl = `${JUPITER_QUOTE_URL}?inputMint=${encodeURIComponent(
      inputMint
    )}&outputMint=${encodeURIComponent(outputMint)}&amount=${encodeURIComponent(
      amountRaw
    )}&slippageBps=${slippageBps}`;

    const quoteRes = await fetchWithTimeout(quoteUrl, {
      method: "GET",
      headers: { Accept: "application/json" },
    });

    const quoteJson = (await quoteRes.json()) as RawJupiterQuote;
    if (!quoteRes.ok || !quoteJson?.outAmount) {
      return NextResponse.json(
        {
          error:
            quoteJson?.error ||
            `Jupiter quote unavailable (HTTP ${quoteRes.status})`,
        },
        { status: 502 }
      );
    }

    // 1b. Server-side Pre-Swap Danger Gate when acquiring non-USDC/non-SOL tokens
    // (Never blocks selling back into USDC or SOL so users can always exit positions!)
    const isSafeExitTarget = outputMint === USDC_MINT || outputMint === SOL_MINT;
    if (!riskOverrideConfirmed && !isSafeExitTarget) {
      const impactPct = normalizeJupiterPriceImpactPct(quoteJson.priceImpactPct);
      const onChain = await fetchSolanaMintOnChainIntel(outputMint).catch(() => null);
      const verdict = evaluatePreTradeVerdict({
        baseMint: outputMint,
        baseSymbol: outputSymbol,
        mintAuthorityActive: onChain?.ok ? Boolean(onChain.mintAuthority) : null,
        freezeAuthorityActive: onChain?.ok ? Boolean(onChain.freezeAuthority) : null,
        isToken2022: onChain?.tokenProgram === "token-2022",
        hasPermanentDelegate: Boolean(
          onChain?.extensions.permanentDelegate ?? onChain?.permanentDelegate
        ),
        transferFeeBps:
          onChain?.transferFeeBps ??
          onChain?.transferFeeBasisPoints ??
          onChain?.extensions.transferFeeConfig?.transferFeeBasisPoints ??
          0,
        hasTransferHook: Boolean(onChain?.extensions.transferHook?.programId),
        hasTransferHookAuthority: Boolean(
          !onChain?.extensions.transferHook?.programId &&
            onChain?.extensions.transferHook?.authority
        ),
        isPaused: Boolean(onChain?.extensions.pausableConfig?.paused),
        defaultAccountStateFrozen:
          onChain?.extensions.defaultAccountState?.toLowerCase() === "frozen",
        hasMintCloseAuthority: Boolean(
          onChain?.extensions.mintCloseAuthority ?? onChain?.mintCloseAuthority
        ),
        top10Pct: onChain?.top10SupplyPct ?? null,
        jupiterImpactPct: impactPct,
      });
      if (impactPct >= 10 || verdict.level === "danger") {
        const failedLabels = verdict.checks
          .filter((c) => c.status === "fail")
          .map((c) => c.detailEn)
          .slice(0, 2)
          .join("; ");
        return NextResponse.json(
          {
            error:
              failedLabels ||
              `Blocked high-risk swap (${impactPct.toFixed(2)}% price impact). Pass riskOverrideConfirmed: true to override.`,
            code: "DANGER_RISK_CONFIRM_REQUIRED",
            priceImpactPct: impactPct,
            verdict,
          },
          { status: 422 }
        );
      }
    }

    // 2. Build unsigned VersionedTransaction via Jupiter Swap API (never touches private keys)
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

    const swapRes = await fetchWithTimeout(JUPITER_SWAP_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        quoteResponse: quoteJson,
        userPublicKey,
        wrapAndUnwrapSol: true,
        dynamicComputeUnitLimit: true,
        prioritizationFeeLamports,
      }),
    });

    const swapJson = (await swapRes.json()) as RawJupiterSwapResponse;
    if (!swapRes.ok || typeof swapJson?.swapTransaction !== "string") {
      return NextResponse.json(
        {
          error:
            swapJson?.error ||
            `Jupiter swap transaction build failed (HTTP ${swapRes.status})`,
        },
        { status: 502 }
      );
    }

    const routeLabels = Array.from(
      new Set(
        (quoteJson.routePlan ?? [])
          .map((hop) => hop?.swapInfo?.label?.trim())
          .filter((label): label is string => Boolean(label))
      )
    );

    return NextResponse.json({
      swapTransaction: swapJson.swapTransaction,
      lastValidBlockHeight:
        typeof swapJson.lastValidBlockHeight === "number"
          ? swapJson.lastValidBlockHeight
          : null,
      outAmount: String(quoteJson.outAmount),
      priceImpactPct: normalizeJupiterPriceImpactPct(quoteJson.priceImpactPct),
      routeLabels,
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Jupiter swap builder request failed",
      },
      { status: 502 }
    );
  }
}
