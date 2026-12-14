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
import { CANONICAL_SOLANA_MINTS, SOL_MINT, USDC_MINT, detectTokenImpersonation } from "@/lib/solana-assets";
import { boundary, DAY_SEC, seriesError } from "@/lib/market-risk/closed-candles";
import { fresh } from "@/lib/market-risk/policy";
import { effectiveFeeBps, modelFeeApr } from "@/lib/market-risk/pool-fees";
import { isValidSolanaPubkey } from "@/lib/solana-wallet-client";
import type { OhlcvCandle, SolanaPool } from "@/lib/types";

export const maxDuration = 30;

function currentPool(pool: SolanaPool) {
  const identity = detectTokenImpersonation(pool.baseSymbol, pool.baseMint);
  return !identity.isHomograph && !identity.isFakeCanonical && !pool.suspiciousFlags?.length &&
    !!pool.observation && fresh(pool.observation.observedAt, Date.now()) &&
    !!pool.baseMint && !!pool.quoteMint && pool.baseMint !== pool.quoteMint;
}

// Permit numeric strings from clients, but never coerce null, booleans or blanks into zero.
const numeric = (schema: z.ZodNumber) => z.preprocess(
  v => typeof v === "string" && /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(v.trim()) ? Number(v) : v, schema,
);

const QuantRequestSchema = z.object({
  poolAddress: z
    .string()
    .trim()
    .refine(isValidSolanaPubkey, "poolAddress must be a valid Solana address"),
  mode: z.enum(["analysis", "history"]).default("analysis"),
  baseMint: z.string().refine(isValidSolanaPubkey).optional(),
  quoteMint: z.string().refine(isValidSolanaPubkey).optional(),
  baseSymbol: z.string().trim().min(1).max(24).optional(),
  spotPrice: numeric(z.number().positive("spotPrice must be positive")),
  capitalUsd: numeric(z.number().positive().max(100_000_000)).default(10_000),
  rangeMinPct: numeric(z.number().min(-95).max(400)).default(-15),
  rangeMaxPct: numeric(z.number().min(-90).max(500)).default(20),
  feeTierBps: numeric(z.number().min(0).max(5000)).optional(),
  volume24hUsd: numeric(z.number().min(0)).optional(),
  reserveUsd: numeric(z.number().min(0)).optional(),
  feeAprPct: numeric(z.number().min(0).max(1000)).optional(),
  goldWeightPct: numeric(z.number().min(0).max(100)).default(25),
  usdcWeightPct: numeric(z.number().min(0).max(100)).default(15),
  horizonDays: numeric(z.number().int().min(1).max(180)).default(30),
  paths: numeric(z.number().int().min(100).max(5000)).default(1000),
  seed: numeric(z.number().int()).default(42),
});

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function selectBestPaxgPool(pools: SolanaPool[]): SolanaPool | null {
  if (pools.length === 0) return null;
  const exactBase = pools
    .filter((p) => CANONICAL_SOLANA_MINTS.PAXG.has(p.baseMint) && !p.suspiciousFlags?.length)
    .sort(comparePoolsActiveFirst);
  if (exactBase.length > 0) return exactBase[0];

  return null;
}

function selectBestSolPool(pools: SolanaPool[]): SolanaPool | null {
  if (pools.length === 0) return null;
  const solStable = pools.filter((p) => p.baseMint === SOL_MINT)
    .filter((p) => {
      const base = p.baseSymbol.toUpperCase();
      const quote = p.quoteSymbol.toUpperCase();
      return (base === "SOL" || base === "WSOL") && (quote === "USDC" || quote === "USDT");
    })
    .sort(comparePoolsActiveFirst);
  if (solStable.length > 0) return solStable[0];

  const solBase = pools.filter((p) => p.baseMint === SOL_MINT)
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
}): number | null {
  if (
    params.explicitFeeAprPct !== undefined &&
    Number.isFinite(params.explicitFeeAprPct)
  ) {
    return params.explicitFeeAprPct;
  }

  const minPrice = params.spotPrice * (1 + params.rangeMinPct / 100);
  const maxPrice = params.spotPrice * (1 + params.rangeMaxPct / 100);
  const baseAprPct = modelFeeApr(params.volume24hUsd ?? null, params.reserveUsd ?? 0, params.feeTierBps ?? null);
  if (baseAprPct == null) return null;

  // Canonical anchored two-sided CLMM APR from quant-calculator.ts so Quant Panel,
  // GenUI Micro-Apps, and Historical Backtest all report identical in-range APRs.
  const { effectiveAprPct } = computeClmmSmoothEffectiveApr({
    spotPrice: params.spotPrice,
    lowerPrice: minPrice,
    upperPrice: maxPrice,
    baseAprPct,
  });

  return Number(clamp(effectiveAprPct, 0, CLMM_APR_SMOOTH_CAP).toFixed(1));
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
  if (input.goldWeightPct + input.usdcWeightPct > 100 || input.rangeMinPct >= input.rangeMaxPct) {
    return NextResponse.json({ error: "Invalid range or portfolio weights" }, { status: 400 });
  }
  const historyIssue = (missingAsset: string, reason: string) => NextResponse.json({
    error: "No matching continuous daily series. Requested assets were not substituted.",
    code: "HISTORY_UNAVAILABLE", missingAsset, reason,
  }, { status: 422, headers: { "Cache-Control": "no-store" } });

  // Resolve the actual pair before reading candles. A caller-supplied ticker is only a consistency check.
  const exact = await fetchSolanaPools(input.poolAddress);
  const pool = exact.pools.find(p => p.address === input.poolAddress);
  if (exact.stale || !pool || !currentPool(pool)) return historyIssue(input.poolAddress, "unverified-pool");
  const name = (s: string) => s.trim().replace(/^\$+/, "").toUpperCase().replace(/^WSOL$/, "SOL");
  const isGold = CANONICAL_SOLANA_MINTS.PAXG.has(pool.baseMint);
  const isSol = pool.baseMint === SOL_MINT;
  const isUsdc = pool.baseMint === USDC_MINT;
  const primarySymbol = isGold ? "PAXG" : isSol ? "SOL" : isUsdc ? "USDC" : pool.baseSymbol;
  const expectedMint = CANONICAL_SOLANA_MINTS[name(pool.baseSymbol)];
  if (!primarySymbol || Object.hasOwn(Object.prototype, primarySymbol) ||
      (expectedMint && !expectedMint.has(pool.baseMint)) ||
      (input.baseSymbol && name(input.baseSymbol) !== name(primarySymbol)) ||
      (input.baseMint && pool.baseMint !== input.baseMint) ||
      (input.quoteMint && pool.quoteMint !== input.quoteMint)) return historyIssue(input.poolAddress, "pool-mismatch");

  const needGold = input.goldWeightPct > 0 && !isGold;
  const needSol = !isSol && input.mode !== "history";
  const [primary, goldPools, solPools] = await Promise.all([
    fetchPoolOhlcv90d(pool.address, pool, true),
    needGold ? fetchSolanaPools("PAXG", "rwa") : null,
    needSol ? fetchSolanaPools("SOL", "top-solana") : null,
  ]);
  const goldPool = goldPools && !goldPools.stale ? selectBestPaxgPool(goldPools.pools.filter(currentPool)) : null;
  const solPool = solPools && !solPools.stale ? selectBestSolPool(solPools.pools.filter(currentPool)) : null;
  if (needGold && !goldPool) return historyIssue("PAXG", "unverified-pool");
  const [gold, sol] = await Promise.all([
    goldPool ? fetchPoolOhlcv90d(goldPool.address, goldPool, true) : null,
    solPool ? fetchPoolOhlcv90d(solPool.address, solPool, true) : null,
  ]);
  const now = Date.now();
  const through = boundary(now, DAY_SEC);
  const issue = (series: typeof primary) => {
    if (series.stale || !series.observedAt || !fresh(series.observedAt, now) ||
        series.source === "fallback" || series.timeframe !== "day" || series.candles.length < 3)
      return series.unavailableReason ?? "insufficient-or-stale-history";
    return seriesError(series.candles, through, DAY_SEC);
  };
  const primaryIssue = issue(primary);
  if (primaryIssue) return historyIssue(primarySymbol, primaryIssue);
  if (gold) {
    const reason = issue(gold);
    if (reason) return historyIssue("PAXG", reason);
  }

  const provenance = (p: SolanaPool, series: typeof primary) => ({
    network: "solana", poolAddress: p.address, baseMint: p.baseMint, quoteMint: p.quoteMint,
    source: series.source, observedAt: series.observedAt, currency: "usd", intervalSeconds: DAY_SEC,
    start: series.candles[0].timestamp, throughExclusive: through, closes: series.candles.length,
  });
  const markets = { primary: provenance(pool, primary), gold: gold && goldPool ? provenance(goldPool, gold) : null };
  if (input.mode === "history") {
    return NextResponse.json({
      markets, candles: primary.candles, goldCandles: isGold ? primary.candles : gold?.candles ?? [],
      computedAt: new Date(now).toISOString(),
    }, { headers: { "Cache-Control": "no-store" } });
  }

  const seriesMap: Record<string, OhlcvCandle[]> = { [primarySymbol]: primary.candles };
  const assetSources: Record<string, string> = { [primarySymbol]: primary.source };
  if (gold) { seriesMap.PAXG = gold.candles; assetSources.PAXG = gold.source; }
  // An optional correlation series must never shorten the weighted portfolio's return window.
  const length = Math.min(primary.candles.length, gold?.candles.length ?? Infinity);
  const includeSol = !!sol && !issue(sol) && sol.candles.length >= length;
  if (includeSol && sol) { seriesMap.SOL = sol.candles; assetSources.SOL = sol.source; }
  const aligned = alignMultiAssetCandles(seriesMap);
  if (aligned.dates.length !== length) return historyIssue(primarySymbol, "unaligned-series");
  const { alignedCloses, dates } = aligned;
  if (!isUsdc) {
    alignedCloses.USDC = dates.map(() => 1);
    assetSources.USDC = "constant-peg-assumption";
  }
  const weights = Object.fromEntries(Object.keys(alignedCloses).map(sym => [sym, 0]));
  weights[primarySymbol] = 100 - input.goldWeightPct - input.usdcWeightPct;
  if (input.goldWeightPct > 0) weights.PAXG += input.goldWeightPct;
  weights.USDC += input.usdcWeightPct;

  try {
    const portfolio = computeProPortfolioAnalytics({
      alignedCloses, weights, dates, capitalUsd: input.capitalUsd, primaryAsset: primarySymbol,
    });

    const { rangeMinPct, rangeMaxPct } = input;
    const feeTierBps = input.feeTierBps ?? effectiveFeeBps(pool) ?? undefined;
    const feeAprPct = computeInRangeFeeAprPct({
      spotPrice: input.spotPrice, rangeMinPct, rangeMaxPct, feeTierBps,
      volume24hUsd: input.volume24hUsd ?? pool.volume24hUsd ?? undefined,
      reserveUsd: input.reserveUsd ?? pool.reserveUsd, explicitFeeAprPct: input.feeAprPct,
    });
    const feeSource = input.feeAprPct !== undefined ? "scenario-apr" : feeAprPct === null ? "unavailable"
      : [input.feeTierBps, input.volume24hUsd, input.reserveUsd].some(v => v !== undefined)
        ? "modeled-with-scenario-inputs" : "modeled-from-market";
    const monteCarlo = feeAprPct == null ? null : runMonteCarloSimulation({
      candles: primary.candles, spotPrice: input.spotPrice, capitalUsd: input.capitalUsd,
      rangeMinPct, rangeMaxPct, feeAprPct, horizonDays: input.horizonDays, paths: input.paths, seed: input.seed,
    });
    const warnings = [
      length < 15 && "Fewer than 14 daily returns. Annualized estimates and tail metrics are unstable.",
      !monteCarlo && "Missing fee data. No LP projection.",
      monteCarlo?.clippedSteps && "Simulation hit numerical bounds. Extreme tail results are truncated.",
      needSol && !includeSol && "No SOL comparison covering the requested window.",
      !isUsdc && input.usdcWeightPct > 0 && "USDC held at 1 USD by assumption. Depeg risk excluded.",
    ].filter(Boolean);
    return NextResponse.json({
      monteCarlo, portfolio, correlation: portfolio.correlation, candleCount: primary.candles.length,
      alignedDays: dates.length, feeAprUsedPct: feeAprPct, feeSource, source: primary.source,
      isSyntheticFallback: false, warning: warnings.join(" ") || null, assetSources,
      markets: { ...markets, sol: includeSol && solPool && sol ? provenance(solPool, sol) : null },
      assumptions: {
        spotPrice: input.spotPrice, spotSource: "scenario", portfolio: "daily rebalance without costs",
        riskFreeRate: 0, annualizationDays: 365, lp: "hypothetical V3 with a USD quote and daily closing marks",
        feeTierBps: feeTierBps ?? null, volume24hUsd: input.volume24hUsd ?? pool.volume24hUsd,
        reserveUsd: input.reserveUsd ?? pool.reserveUsd,
        overrides: (["feeAprPct", "feeTierBps", "volume24hUsd", "reserveUsd"] as const).filter(k => input[k] != null),
      },
      computedAt: new Date(now).toISOString(),
    });
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return NextResponse.json({ code: "UNREPRESENTABLE_ESTIMATE",
      error: "These prices or returns exceed numerical precision." },
      { status: 422, headers: { "Cache-Control": "no-store" } });
  }
}
