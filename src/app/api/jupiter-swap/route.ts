import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  detectTokenImpersonation,
  normalizeJupiterPriceImpactPct,
} from "@/lib/solana-onchain";
import { isValidSolanaPubkey } from "@/lib/solana-wallet-client";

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
      z.string().trim().regex(/^\d+$/, "amountRaw must be a positive integer string"),
      z.number().int().positive(),
    ])
    .transform((v) => String(v)),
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
