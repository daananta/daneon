import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  comparePoolsActiveFirst,
  fetchPoolOhlcv90d,
  fetchSolanaPools,
} from "@/lib/coingecko";
import {
  CLMM_APR_SMOOTH_CAP,
  computeClmmSmoothEffectiveApr,
} from "@/lib/harness/quant-calculator";
import {
  alignMultiAssetCandles,
  computeProPortfolioAnalytics,
  runMonteCarloSimulation,
} from "@/lib/quant-pro";
import {
  checkRateLimit,
  getClientIp,
  readJsonBodyWithLimit,
} from "@/lib/rate-limit";
import { isValidSolanaPubkey } from "@/lib/solana-wallet-client";
import type { OhlcvCandle, SolanaPool } from "@/lib/types";

export const maxDuration = 30;

const FALLBACK_SOL_USDC_POOL = "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE";

const QuantRequestSchema = z.object({
  poolAddress: z
    .string()
    .trim()
    .refine(isValidSolanaPubkey, "poolAddress must be a valid Solana address"),
  baseSymbol: z.string().trim().min(1).max(24).optional(),
  spotPrice: z.coerce.number().positive("spotPrice must be positive"),
  capitalUsd: z.coerce.number().positive().max(100_000_000).default(10_000),
  rangeMinPct: z.coerce.number().min(-95).max(400).default(-15),
  rangeMaxPct: z.coerce.number().min(-90).max(500).default(20),
  feeTierBps: z.coerce.number().min(0).max(5000).optional(),
  volume24hUsd: z.coerce.number().min(0).optional(),
  reserveUsd: z.coerce.number().min(0).optional(),
  feeAprPct: z.coerce.number().min(0).max(1000).optional(),
  goldWeightPct: z.coerce.number().min(0).max(100).default(25),
  usdcWeightPct: z.coerce.number().min(0).max(100).default(15),
  horizonDays: z.coerce.number().int().min(1).max(180).default(30),
  paths: z.coerce.number().int().min(100).max(5000).default(1000),
  seed: z.coerce.number().int().default(42),
});

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function selectBestPaxgPool(pools: SolanaPool[]): SolanaPool | null {
  if (pools.length === 0) return null;
  const exactBase = pools
    .filter((p) => p.baseSymbol.toUpperCase() === "PAXG")
    .sort(comparePoolsActiveFirst);
  if (exactBase.length > 0) return exactBase[0];

  const mentionsPaxg = pools
    .filter(
      (p) =>
        p.baseSymbol.toUpperCase().includes("PAXG") ||
        p.name.toUpperCase().includes("PAXG")
    )
    .sort(comparePoolsActiveFirst);
  if (mentionsPaxg.length > 0) return mentionsPaxg[0];

  return null;
}

function selectBestSolPool(pools: SolanaPool[]): SolanaPool | null {
  if (pools.length === 0) return null;
  const solStable = pools
    .filter((p) => {
      const base = p.baseSymbol.toUpperCase();
      const quote = p.quoteSymbol.toUpperCase();
      return (base === "SOL" || base === "WSOL") && (quote === "USDC" || quote === "USDT");
    })
    .sort(comparePoolsActiveFirst);
  if (solStable.length > 0) return solStable[0];

  const solBase = pools
    .filter((p) => {
      const base = p.baseSymbol.toUpperCase();
      return base === "SOL" || base === "WSOL";
    })
    .sort(comparePoolsActiveFirst);
  if (solBase.length > 0) return solBase[0];

  return null;
}

function computeInRangeFeeAprPct(params: {
  spotPrice: number;
  rangeMinPct: number;
  rangeMaxPct: number;
  feeTierBps?: number;
  volume24hUsd?: number;
  reserveUsd?: number;
  explicitFeeAprPct?: number;
}): number {
  if (
    params.explicitFeeAprPct !== undefined &&
    Number.isFinite(params.explicitFeeAprPct)
  ) {
    return Number(clamp(params.explicitFeeAprPct, 0, CLMM_APR_SMOOTH_CAP).toFixed(1));
  }

  const minPrice = Math.max(
    params.spotPrice * (1 + params.rangeMinPct / 100),
    params.spotPrice * 0.05
  );
  const maxPrice = Math.max(
    params.spotPrice * (1 + params.rangeMaxPct / 100),
    minPrice * 1.04
  );

  let baseAprPct = 24;
  if (
    params.volume24hUsd !== undefined &&
    params.reserveUsd !== undefined &&
    params.reserveUsd > 0
  ) {
    const feeRate = (params.feeTierBps ?? 25) / 10_000;
    const tvl = Math.max(params.reserveUsd, 10_000);
    const dailyPoolFeeYield = (params.volume24hUsd * feeRate) / tvl;
    baseAprPct = clamp(dailyPoolFeeYield * 365 * 100, 1, 250);
  }

  // Canonical anchored two-sided CLMM APR from quant-calculator.ts so Quant Panel,
  // GenUI Micro-Apps, and Historical Backtest all report identical in-range APRs.
  const { effectiveAprPct } = computeClmmSmoothEffectiveApr({
    spotPrice: params.spotPrice,
    lowerPrice: minPrice,
    upperPrice: maxPrice,
    baseAprPct,
  });

  return Number(clamp(effectiveAprPct, 0.1, CLMM_APR_SMOOTH_CAP).toFixed(1));
}

export async function POST(request: NextRequest) {
  const clientIp = getClientIp(request);
  const rl = checkRateLimit(`quant:${clientIp}`, {
    limit: 90,
    windowMs: 60_000,
  });
  if (!rl.ok) {
    return NextResponse.json(
      { error: "Too many quant simulation requests. Please wait a moment." },
      {
        status: 429,
        headers: {
          "Cache-Control": "no-store",
          "Retry-After": String(rl.retryAfterSec),
          "X-RateLimit-Remaining": "0",
        },
      }
    );
  }

  const bodyRes = await readJsonBodyWithLimit(request, 65_536);
  if (!bodyRes.ok) {
    return NextResponse.json(
      { error: bodyRes.error },
      { status: bodyRes.status, headers: { "Cache-Control": "no-store" } }
    );
  }
  const rawBody = bodyRes.data;

  const parsed = QuantRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Invalid quant request parameters",
        details: parsed.error.flatten().fieldErrors,
      },
      { status: 400 }
    );
  }

  const input = parsed.data;
  const rangeMinPct = Math.min(input.rangeMinPct, input.rangeMaxPct - 1);
  const rangeMaxPct = Math.max(input.rangeMaxPct, rangeMinPct + 1);

  // Fetch primary pool 90d candles + real Solana PAXG & SOL pool candidates in parallel
  const [primaryOhlcv, paxgPoolsRes, solPoolsRes] = await Promise.all([
    fetchPoolOhlcv90d(input.poolAddress, input.spotPrice),
    fetchSolanaPools("PAXG", "rwa"),
    fetchSolanaPools("SOL", "top-solana"),
  ]);

  const paxgPool = selectBestPaxgPool(paxgPoolsRes.pools);
  const solPool = selectBestSolPool(solPoolsRes.pools);
  const solPoolAddress = solPool?.address || FALLBACK_SOL_USDC_POOL;

  const matchedPool =
    [...solPoolsRes.pools, ...paxgPoolsRes.pools].find(
      (p) => p.address === input.poolAddress
    ) || null;

  const inferredSymbol =
    input.baseSymbol ||
    matchedPool?.baseSymbol ||
    (input.poolAddress === FALLBACK_SOL_USDC_POOL ? "SOL" : "ASSET");
  const primarySymbol = inferredSymbol.trim() || "ASSET";
  const primaryUpper = primarySymbol.toUpperCase();

  const needPaxgFetch =
    primaryUpper !== "PAXG" &&
    paxgPool !== null &&
    paxgPool.address !== input.poolAddress;
  const needSolFetch =
    primaryUpper !== "SOL" &&
    primaryUpper !== "WSOL" &&
    solPoolAddress !== input.poolAddress;

  const [paxgOhlcv, solOhlcv] = await Promise.all([
    needPaxgFetch && paxgPool
      ? fetchPoolOhlcv90d(paxgPool.address, paxgPool.priceUsd || 2650)
      : Promise.resolve(null),
    needSolFetch
      ? fetchPoolOhlcv90d(solPoolAddress, solPool?.priceUsd || 180)
      : Promise.resolve(null),
  ]);

  const assetSources: Record<string, string> = {
    [primarySymbol]: primaryOhlcv.source,
    USDC: "constant-peg",
  };

  // Build synchronous multi-asset OHLCV map from real CoinGecko Pro candles
  const fullSeriesMap: Record<string, OhlcvCandle[]> = {
    [primarySymbol]: primaryOhlcv.candles,
  };

  if (primaryUpper !== "PAXG" && paxgOhlcv && paxgOhlcv.candles.length >= 3) {
    fullSeriesMap["PAXG"] = paxgOhlcv.candles;
    assetSources["PAXG"] = paxgOhlcv.source;
  }

  if (
    primaryUpper !== "SOL" &&
    primaryUpper !== "WSOL" &&
    solOhlcv &&
    solOhlcv.candles.length >= 3
  ) {
    fullSeriesMap["SOL"] = solOhlcv.candles;
    assetSources["SOL"] = solOhlcv.source;
  }

  let aligned = alignMultiAssetCandles(fullSeriesMap);

  // If a secondary pool had very short/non-overlapping history (<5 common days),
  // gracefully drop the sparse secondary series so primary + remaining real series stay intact.
  if (aligned.dates.length < 5 && Object.keys(fullSeriesMap).length > 1) {
    const candidates: Array<Record<string, OhlcvCandle[]>> = [];
    if (fullSeriesMap["PAXG"]) {
      candidates.push({
        [primarySymbol]: primaryOhlcv.candles,
        PAXG: fullSeriesMap["PAXG"],
      });
    }
    if (fullSeriesMap["SOL"]) {
      candidates.push({
        [primarySymbol]: primaryOhlcv.candles,
        SOL: fullSeriesMap["SOL"],
      });
    }
    candidates.push({ [primarySymbol]: primaryOhlcv.candles });

    for (const candidate of candidates) {
      const attempt = alignMultiAssetCandles(candidate);
      if (attempt.dates.length > aligned.dates.length) {
        aligned = attempt;
        if (aligned.dates.length >= 5) break;
      }
    }
  }

  // Append USDC at constant 1.0 on the exact aligned UTC date grid
  const alignedCloses: Record<string, number[]> = { ...aligned.alignedCloses };
  if (primaryUpper !== "USDC") {
    alignedCloses["USDC"] = aligned.dates.map(() => 1.0);
  }

  // Build portfolio weights (primary asset + PAXG gold hedge + USDC dry powder; SOL tracked in correlation matrix)
  const goldW = clamp(input.goldWeightPct, 0, 100);
  const usdcW = clamp(input.usdcWeightPct, 0, 100);
  const activeW = Math.max(0, 100 - goldW - usdcW);

  const weights: Record<string, number> = {};
  for (const sym of Object.keys(alignedCloses)) {
    weights[sym] = 0;
  }

  if (primaryUpper === "PAXG") {
    weights[primarySymbol] = activeW + goldW;
    if ("USDC" in alignedCloses) weights["USDC"] = usdcW;
  } else if (primaryUpper === "USDC") {
    weights[primarySymbol] = activeW + usdcW;
    if ("PAXG" in alignedCloses) weights["PAXG"] = goldW;
  } else {
    weights[primarySymbol] = activeW;
    if ("PAXG" in alignedCloses) weights["PAXG"] = goldW;
    if ("USDC" in alignedCloses) weights["USDC"] = usdcW;
  }

  const portfolio = computeProPortfolioAnalytics({
    alignedCloses,
    weights,
    dates: aligned.dates,
    capitalUsd: input.capitalUsd,
    primaryAsset: primarySymbol,
  });

  const feeAprPct = computeInRangeFeeAprPct({
    spotPrice: input.spotPrice,
    rangeMinPct,
    rangeMaxPct,
    feeTierBps: input.feeTierBps ?? matchedPool?.feeTierBps,
    volume24hUsd: input.volume24hUsd ?? matchedPool?.volume24hUsd,
    reserveUsd: input.reserveUsd ?? matchedPool?.reserveUsd,
    explicitFeeAprPct: input.feeAprPct,
  });

  const monteCarlo = runMonteCarloSimulation({
    candles: primaryOhlcv.candles,
    spotPrice: input.spotPrice,
    capitalUsd: input.capitalUsd,
    rangeMinPct,
    rangeMaxPct,
    feeAprPct,
    horizonDays: input.horizonDays,
    paths: input.paths,
    seed: input.seed,
  });

  const isSyntheticFallback = primaryOhlcv.source === "fallback";

  return NextResponse.json({
    monteCarlo,
    portfolio,
    correlation: portfolio.correlation,
    candleCount: primaryOhlcv.candles.length,
    alignedDays: aligned.dates.length,
    feeAprUsedPct: feeAprPct,
    source: primaryOhlcv.source,
    isSyntheticFallback,
    warning: isSyntheticFallback
      ? "Upstream 90d OHLCV unavailable; metrics were computed from a synthetic fallback series and should not be treated as historical performance."
      : null,
    assetSources,
    computedAt: new Date().toISOString(),
  });
}
