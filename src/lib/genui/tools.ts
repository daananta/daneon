import Decimal from "decimal.js";
import { clmmVenue, effectiveFeeBps, verifiedClmm } from "@/lib/market-risk/pool-fees";
import { DAY_SEC, FOUR_HOURS_SEC } from "@/lib/market-risk/closed-candles";
import { quantile } from "@/lib/quant-pro";
import { plannerBuyQuote } from "@/lib/ticket-quote";
import {
  fetchPoolOhlcv90d,
  fetchSolanaPools,
  fetchTokenSafetyAndTrades,
} from "@/lib/coingecko";
import { fetchLpReplay } from "./pool-replay";
import { unavailableReplay } from "./replay-summary";
import { isReplayProvider, replayEvidenceIssue } from "./replay-series";
import { MIN_RWA_RESERVE_USD } from "./types";
import { formatUsdCompact } from "@/lib/format";
import {
  detectTokenImpersonation,
  evaluatePreTradeVerdict,
  evaluateUnifiedSolanaRisk,
  fetchJupiterLiveQuote,
  fetchJupiterDirectSwapQuote,
  USDC_MINT,
  SOL_MINT,
  fetchSolanaMintOnChainIntel,
  formatPreTradeVerdictHeadline,
  parseCoinGeckoAuthorityFlag,
} from "@/lib/solana-onchain";
import type { PoolPreset, SolanaPool } from "@/lib/types";
import type { AgentToolStep } from "@/whiteboard/types";
import { computeClmmSmoothEffectiveApr } from "@/lib/harness/quant-calculator";
import { setBoundedMap } from "@/lib/rate-limit";
import type { SolanaWalletPortfolio } from "@/lib/solana-wallet-client";
import { runWalletSurgeryAudit } from "@/lib/solana-wallet-surgery";
import { clampNum as clamp } from "@/lib/strategy-ir/formula-helpers";
import { RWA_SYMBOLS, USD_PEGGED_SYMBOLS } from "@/lib/solana-assets";
import type {
  GatheredEvidence,
  MultiPoolScanCandidate,
  MultiPoolScanEvidence,
  VolatilityAnalysis,
} from "./types";

const POOL_METADATA_CACHE_TTL_MS = 90_000;
const POOL_METADATA_CACHE_MAX_SIZE = 200;

interface PoolMetadataCacheEntry {
  data: SolanaPool;
  expiresAt: number;
}

const poolMetadataStore = new Map<string, PoolMetadataCacheEntry>();

// Bounded TTL module-level pool metadata cache (90s TTL, max 200 entries) so follow-up
// turns immediately resolve activePoolAddress without unbounded memory growth.
export const poolMetadataCache = {
  get(key: string): SolanaPool | undefined {
    const entry = poolMetadataStore.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      poolMetadataStore.delete(key);
      return undefined;
    }
    return entry.data;
  },
  set(key: string, data: SolanaPool) {
    const now = Date.now();
    const obsTimes = [data.observation?.observedAt, data.clmmObservation?.observedAt].filter(
      (t): t is number => typeof t === "number" && Number.isFinite(t) && t > 0,
    );
    const earliestObs = obsTimes.length ? Math.min(...obsTimes) : null;
    // Leave 5s of the 120s freshness window for planning after a cache hit.
    const maxByObs = earliestObs !== null
      ? earliestObs + 115_000 : now + POOL_METADATA_CACHE_TTL_MS;
    // Never pin a CLMM pool whose RPC verification failed for the full 90s price TTL.
    const maxTtl = clmmVenue(data.dexId) && !data.clmmObservation ? 5_000 : POOL_METADATA_CACHE_TTL_MS;
    const expiresAt = Math.min(now + maxTtl, maxByObs);
    if (expiresAt <= now) return this;
    setBoundedMap(
      poolMetadataStore,
      key,
      { data, expiresAt },
      POOL_METADATA_CACHE_MAX_SIZE
    );
    return this;
  },
  has(key: string): boolean {
    return this.get(key) !== undefined;
  },
  delete(key: string): boolean {
    return poolMetadataStore.delete(key);
  },
  clear(): void {
    poolMetadataStore.clear();
  },
  get size(): number {
    const now = Date.now();
    for (const [k, entry] of poolMetadataStore) {
      if (entry.expiresAt <= now) {
        poolMetadataStore.delete(k);
      }
    }
    return poolMetadataStore.size;
  },
};

export function cachePools(pools: SolanaPool[]): void {
  for (const p of pools) {
    if (p.address) poolMetadataCache.set(p.address, p);
  }
}

export async function resolvePoolByAddress(
  poolAddress: string
): Promise<SolanaPool | null> {
  if (!poolAddress) return null;
  const cached = poolMetadataCache.get(poolAddress);
  if (cached) return cached;

  // Reuse the terminal's server-side snapshot before spending quota on
  // another request. Only look up the requested address on a cache miss.
  const top = await fetchSolanaPools("", "top-solana");
  if (!top.stale) cachePools(top.pools);
  const match = poolMetadataCache.get(poolAddress);
  if (match) return match;
  const exact = await fetchSolanaPools(poolAddress, "top-solana");
  if (!exact.stale) cachePools(exact.pools);
  return poolMetadataCache.get(poolAddress) ?? null;
}

function isRwaTokenSymbol(sym?: string | null): boolean {
  return RWA_SYMBOLS.has((sym ?? "").trim().toUpperCase());
}

export function isCrossAssetGoldOrRwaQuotedPool(pool: SolanaPool): boolean {
  return isRwaTokenSymbol(pool.quoteSymbol);
}

/**
 * Enforces strict base-symbol matching and blocks cross-asset gold/RWA-quoted pools
 * (e.g. ORCA/XAUt0 at $3,757.37) from ever being bound as a SOL pool or assigning
 * their price to an unrelated base symbol.
 */
export function isTrustedPoolForBaseSymbol(
  pool: SolanaPool | null | undefined,
  targetBaseSymbol: string,
): pool is SolanaPool {
  if (!pool || !Number.isFinite(pool.priceUsd) || pool.priceUsd <= 0) return false;
  const target = targetBaseSymbol.trim().replace(/^\$+/, "").toUpperCase();
  const base = (pool.baseSymbol || "").trim().replace(/^\$+/, "").toUpperCase();
  if (!target || !base) return false;
  const baseMatches =
    base === target ||
    (target === "SOL" && base === "WSOL") ||
    (target === "WSOL" && base === "SOL");
  if (!baseMatches || !pool.baseMint || pool.suspiciousFlags?.length) return false;
  const identity = detectTokenImpersonation(base, pool.baseMint);
  if (identity.isFakeCanonical || identity.isHomograph) return false;
  if (isCrossAssetGoldOrRwaQuotedPool(pool) && !isRwaTokenSymbol(target)) {
    return false;
  }
  // Sanity guard preventing inverted gold/BTC price pollution onto SOL ($3,757.37)
  if ((target === "SOL" || target === "WSOL") && pool.priceUsd > 2_000) {
    return false;
  }
  return true;
}

export function selectBestPoolForSymbol(
  pools: SolanaPool[],
  targetBaseSymbol: string,
): SolanaPool | null {
  const trusted = pools.filter((p) => isTrustedPoolForBaseSymbol(p, targetBaseSymbol));
  if (!trusted.length || new Set(trusted.map(p => p.baseMint)).size !== 1) return null;
  const stable = (p: SolanaPool) => Number(USD_PEGGED_SYMBOLS.has(p.quoteSymbol.toUpperCase()));
  return trusted.sort((a, b) => stable(b) - stable(a) || b.reserveUsd - a.reserveUsd ||
    (b.volume24hUsd ?? -1) - (a.volume24hUsd ?? -1) || a.address.localeCompare(b.address))[0];
}

export function buildSafePriceMap(pools: SolanaPool[]): Record<string, number> {
  const map: Record<string, number> = {};
  for (const p of pools) {
    const sym = (p.baseSymbol || "").trim().replace(/^\$+/, "").toUpperCase();
    if (!sym) continue;
    if (!isTrustedPoolForBaseSymbol(p, sym)) continue;
    if (!(sym in map)) {
      map[sym] = p.priceUsd;
    }
  }
  return map;
}

export function computeVolatilityFromCandles(
  poolAddress: string,
  _spotPrice: number,
  candles: Array<{ close: number; timestamp?: number }>,
  source: string
): VolatilityAnalysis & { isSyntheticFallback: boolean } {
  if (candles.length < 3 || /fallback|synthetic/i.test(source) ||
      candles.some(c => !Number.isFinite(c.close) || c.close <= 0)) {
    throw new RangeError("At least three observed prices are required for volatility");
  }
  // Undated in-memory vectors keep the daily convention explicitly. Provider bars must be contiguous.
  const assumedDaily = candles.every(c => c.timestamp === undefined);
  const bars = candles.map((c, i) => {
    const t = c.timestamp ?? NaN;
    return { close: c.close, time: assumedDaily ? i * DAY_SEC : t > 1e12 ? t / 1000 : t };
  }).sort((a, b) => a.time - b.time);
  const intervalSeconds = bars[1].time - bars[0].time;
  if ((intervalSeconds !== DAY_SEC && intervalSeconds !== FOUR_HOURS_SEC) ||
      bars.some((bar, i) => !Number.isSafeInteger(bar.time) || bar.time < 0 ||
        (i > 0 && bar.time !== bars[i - 1].time + intervalSeconds))) {
    throw new RangeError("Expected contiguous daily or four-hour observations");
  }
  const closes = bars.map(b => b.close);
  const effectiveSpot = closes[closes.length - 1];
  const barsPerDay = DAY_SEC / intervalSeconds;
  const logReturns: number[] = [];
  const returns: number[] = [];
  let peak = closes[0];
  let maxDd = 0;

  for (let i = 0; i < closes.length; i += 1) {
    const c = closes[i];
    if (c > peak) peak = c;
    const dd = ((c - peak) / peak) * 100;
    if (dd < maxDd) maxDd = dd;

    if (i > 0) {
      const r = (c - closes[i - 1]) / closes[i - 1];
      if (!Number.isFinite(r * 100) || r <= -1) throw new RangeError("Unrepresentable return");
      logReturns.push(Math.log1p(r));
      returns.push(r);
    }
  }

  const mean = logReturns.reduce((a, b) => a + b, 0) / logReturns.length;
  const variance =
    logReturns.reduce((acc, r) => acc + (r - mean) ** 2, 0) /
    Math.max(logReturns.length - 1, 1);
  const sigmaPerBar = Math.sqrt(Math.max(variance, 0));
  const sigmaDaily = sigmaPerBar * Math.sqrt(barsPerDay);
  const sigmaDailyPct = Number((sigmaDaily * 100).toFixed(2));
  const sigmaAnnualPct = Number((sigmaDaily * Math.sqrt(365) * 100).toFixed(1));
  const band30dPct = Number((sigmaDaily * Math.sqrt(30) * 100).toFixed(1));

  returns.sort((a, b) => a - b);
  const tail = Number((100 * quantile(returns, 0.05)).toFixed(2));
  const var95Pct = Object.is(tail, -0) ? 0 : tail;
  const worstBarReturnPct = Number((100 * returns[0]).toFixed(2));
  const periodReturn = (effectiveSpot - closes[0]) / closes[0];
  if (!Number.isFinite(periodReturn * 100)) throw new RangeError("Unrepresentable period return");
  const periodReturnPct = Number((periodReturn * 100).toFixed(2));
  const recent30 = closes.slice(-30 * barsPerDay);
  const high30d = Math.max(...recent30);
  const low30d = Math.min(...recent30);
  const suggestedRangeMinPct = -Math.round(clamp(band30dPct * 0.85, 6, 45));
  const suggestedRangeMaxPct = Math.round(clamp(band30dPct * 1.12, 8, 70));

  return {
    poolAddress,
    candleCount: closes.length,
    source, intervalSeconds, assumedDaily,
    isSyntheticFallback: false,
    spotPrice: effectiveSpot,
    sigmaDailyPct,
    sigmaAnnualPct,
    band30dPct,
    var95Pct, worstBarReturnPct,
    maxDrawdown90dPct: Number(maxDd.toFixed(2)),
    periodReturnPct,
    high30d,
    low30d,
    suggestedRangeMinPct,
    suggestedRangeMaxPct,
  };
}

function observedVolatility(...args: Parameters<typeof computeVolatilityFromCandles>) {
  if (args[2].some(c => c.timestamp == null)) return null;
  try {
    return computeVolatilityFromCandles(...args);
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}

export class AgentToolRunner {
  public readonly trace: AgentToolStep[] = [];
  public readonly evidence: GatheredEvidence = {
    pools: [],
    primaryPool: null,
    poolsByMint: {},
    risk: null,
    risksByMint: {},
    jupiter: null,
    jupiterByMint: {},
    volatility: null,
  };
  private stepSeq = 0;
  private onTrace?: (step: AgentToolStep) => void;
  public readonly sessionId?: string;
  private readonly isVi: boolean;

  constructor(
    onTrace?: (step: AgentToolStep) => void,
    sessionId?: string,
    locale: "vi" | "en" = "en",
  ) {
    this.onTrace = onTrace;
    this.sessionId = sessionId;
    this.isVi = locale === "vi";
  }

  private cgProviderLabel(): string {
    return process.env.COINGECKO_API_KEY?.trim() ? "CoinGecko Pro" : "CoinGecko";
  }

  private startStep(tool: string, label: string): AgentToolStep {
    this.stepSeq += 1;
    const step: AgentToolStep = {
      id: `step_${this.stepSeq}_${tool}`,
      tool,
      status: "running",
      label,
    };
    this.trace.push(step);
    this.onTrace?.({ ...step });
    return step;
  }

  finishIncompleteSteps() {
    for (const step of this.trace) {
      if (step.status === "running") this.finishStep(step, this.isVi ? "Chưa có dữ liệu" : "Data unavailable", false);
    }
  }

  private finishStep(step: AgentToolStep, summary: string, available = true): void {
    step.status = available ? "done" : "unavailable";
    step.summary = summary;
    this.onTrace?.({ ...step });
  }

  async searchCoinGeckoPools(args: {
    query?: string;
    preset?: PoolPreset;
  }): Promise<Record<string, unknown>> {
    const cleanQuery = (args.query || "").trim();
    const preset: PoolPreset =
      args.preset === "rwa" || args.preset === "meme"
        ? args.preset
        : isRwaTokenSymbol(cleanQuery)
          ? "rwa"
          : "top-solana";

    const cgLabel = this.cgProviderLabel();
    const step = this.startStep(
      "search_coingecko_pools",
      this.isVi
        ? cleanQuery
          ? `${cgLabel}: Đang tìm pool Solana cho ${cleanQuery}`
          : `${cgLabel}: Đang quét nhóm pool ${preset}`
        : cleanQuery
          ? `${cgLabel}: Searching Solana pools for ${cleanQuery}`
          : `${cgLabel}: Scanning ${preset} Solana pools`
    );

    let pools: SolanaPool[] = [];
    let source = process.env.COINGECKO_API_KEY?.trim()
      ? "coingecko-pro"
      : "geckoterminal-public";

    if (/^w?sol$/i.test(cleanQuery)) {
      const [top, direct] = await Promise.all([
        fetchSolanaPools("", "top-solana"),
        fetchSolanaPools("SOL", "top-solana"),
      ]);
      source = direct.stale ? top.source : direct.source;
      const combinedByAddr = new Map<string, SolanaPool>();
      for (const p of [...(top.stale ? [] : top.pools), ...(direct.stale ? [] : direct.pools)]) {
        if (!p.address) continue;
        const prev = combinedByAddr.get(p.address);
        if (!prev || (!prev.clmmObservation && p.clmmObservation)) {
          combinedByAddr.set(p.address, p);
        }
      }
      const solBase = [...combinedByAddr.values()].filter((p) => isTrustedPoolForBaseSymbol(p, "SOL"));
      const solUsd = solBase.filter((p) =>
        USD_PEGGED_SYMBOLS.has(p.quoteSymbol.toUpperCase())
      );
      const ranked = (solUsd.length > 0 ? solUsd : solBase)
        .slice()
        .sort(
          (a, b) =>
            b.reserveUsd * 0.6 + (b.volume24hUsd ?? 0) * 0.4 - (a.reserveUsd * 0.6 + (a.volume24hUsd ?? 0) * 0.4)
        );
      pools = ranked;
    } else if (cleanQuery.length >= 2) {
      const res = await fetchSolanaPools(cleanQuery, preset);
      source = res.source;
      const upper = cleanQuery.toUpperCase();
      const trustedExact = (res.stale ? [] : res.pools).filter((p) => isTrustedPoolForBaseSymbol(p, upper));
      const otherExact = res.pools.filter(
        (p) => p.baseSymbol.toUpperCase() === upper && !isTrustedPoolForBaseSymbol(p, upper),
      );
      const partial = res.pools.filter(
        (p) => p.baseSymbol.toUpperCase() !== upper && !isCrossAssetGoldOrRwaQuotedPool(p),
      );
      const rankPool = (a: SolanaPool, b: SolanaPool) => {
        const aUsd = USD_PEGGED_SYMBOLS.has(a.quoteSymbol.toUpperCase()) ? 1 : 0;
        const bUsd = USD_PEGGED_SYMBOLS.has(b.quoteSymbol.toUpperCase()) ? 1 : 0;
        if (aUsd !== bUsd) return bUsd - aUsd;
        return (
          b.reserveUsd * 0.45 + (b.volume24hUsd ?? 0) * 0.55 - (a.reserveUsd * 0.45 + (a.volume24hUsd ?? 0) * 0.55)
        );
      };
      trustedExact.sort(rankPool);
      otherExact.sort(rankPool);
      pools = res.stale ? [] : [...trustedExact, ...partial, ...otherExact];
    } else {
      const res = await fetchSolanaPools("", preset);
      source = res.source;
      pools = res.stale ? [] : res.pools;
    }

    cachePools(pools);
    if (pools.length > 0) {
      // Merge newly discovered pools into evidence without wiping earlier primary pools
      const seenAddrs = new Set(this.evidence.pools.map((p) => p.address));
      const merged = [...this.evidence.pools];
      for (const p of pools) {
        if (!seenAddrs.has(p.address)) {
          seenAddrs.add(p.address);
          merged.push(p);
        }
      }
      this.evidence.pools = merged;
      if (!this.evidence.poolsByMint) this.evidence.poolsByMint = {};
      for (const p of pools) {
        if (
          p.baseMint &&
          !this.evidence.poolsByMint[p.baseMint] &&
          isTrustedPoolForBaseSymbol(p, p.baseSymbol)
        ) {
          this.evidence.poolsByMint[p.baseMint] = p;
        }
      }
      if (!this.evidence.primaryPool) {
        const preferredPrimary = cleanQuery.length >= 2 ? selectBestPoolForSymbol(pools, cleanQuery)
          : pools.find(p => isTrustedPoolForBaseSymbol(p, p.baseSymbol));
        if (preferredPrimary) {
          this.evidence.primaryPool = preferredPrimary;
        }
      }
    }

    const topPool = pools[0];
    const summary = topPool
      ? `${topPool.baseSymbol}/${topPool.quoteSymbol} (${topPool.dexName}) · TVL ${formatUsdCompact(topPool.reserveUsd)} · Vol ${formatUsdCompact(topPool.volume24hUsd)}`
      : `No direct Solana pool found for "${cleanQuery || preset}"`;
    this.finishStep(step, summary, pools.length > 0);

    return {
      source,
      count: pools.length,
      topPools: pools.slice(0, 4).map((p) => ({
        address: p.address,
        name: p.name,
        baseSymbol: p.baseSymbol,
        quoteSymbol: p.quoteSymbol,
        baseMint: p.baseMint,
        quoteMint: p.quoteMint,
        dexName: p.dexName,
        priceUsd: p.priceUsd,
        priceChange24h: p.priceChange24h,
        volume24hUsd: p.volume24hUsd == null ? null : Math.round(p.volume24hUsd),
        reserveUsd: Math.round(p.reserveUsd),
        feeTierBps: p.feeTierBps,
        estimatedBaseApr: p.estimatedBaseApr,
        healthScore: p.healthScore,
        healthLabel: p.healthLabel,
        isSolPaired: p.isSolPaired,
      })),
    };
  }

  async inspectTokenAndOnChainRisk(args: {
    mint: string;
    poolAddress: string;
    symbol?: string;
  }): Promise<Record<string, unknown>> {
    const matchedPool =
      (args.poolAddress ? poolMetadataCache.get(args.poolAddress) : undefined) ??
      this.evidence.poolsByMint?.[args.mint] ??
      (this.evidence.primaryPool?.baseMint === args.mint
        ? this.evidence.primaryPool
        : null);
    const symbol = (args.symbol || matchedPool?.baseSymbol || "TOKEN").trim();
    const step = this.startStep(
      "inspect_token_and_onchain_risk",
      this.isVi
        ? `Solana RPC + CoinGecko · Kiểm tra mint ${symbol}, Token-2022 & ví cá voi`
        : `Solana RPC + CoinGecko · Checking ${symbol} mint, Token-2022 and holders`
    );

    const [coingecko, onChain] = await Promise.all([
      fetchTokenSafetyAndTrades(args.mint, args.poolAddress, symbol),
      fetchSolanaMintOnChainIntel(args.mint),
    ]);

    const candidate = this.evidence.jupiterByMint?.[args.mint] ?? this.evidence.jupiter;
    const matchingJupQuote = candidate ? plannerBuyQuote(candidate, args.mint, candidate.quote.inAmountUi) : null;
    const matchingJupImpact = matchingJupQuote?.priceImpactPct ?? null;
    const unified = evaluateUnifiedSolanaRisk(onChain, coingecko, {
      jupiterImpactPct: matchingJupImpact,
    });
    const effectiveTop10Pct = onChain.top10SupplyPct ?? coingecko.top10HolderPct ?? null;

    const riskRecord = {
      mint: args.mint,
      poolAddress: args.poolAddress,
      symbol: coingecko.symbol || symbol,
      coingecko,
      onChain,
      unified,
      effectiveTop10Pct,
    };
    if (!this.evidence.risksByMint) this.evidence.risksByMint = {};
    this.evidence.risksByMint[args.mint] = riskRecord;

    // Never attach a secondary token's risk to primaryPool during multi-token comparisons
    if (
      !this.evidence.primaryPool ||
      this.evidence.primaryPool.baseMint === args.mint
    ) {
      this.evidence.risk = riskRecord;
    }

    const cgAuthActive = (val: string | null | undefined): boolean | null => {
      if (!val) return null;
      const lower = val.trim().toLowerCase();
      if (!lower || ["no", "false", "none", "revoked", "disabled", "null"].includes(lower)) {
        return false;
      }
      return true;
    };
    const mintAuthorityActive = onChain.ok
      ? Boolean(onChain.mintAuthority)
      : cgAuthActive(coingecko.mintAuthority);
    const freezeAuthorityActive = onChain.ok
      ? Boolean(onChain.freezeAuthority)
      : cgAuthActive(coingecko.freezeAuthority);

    const poolTxns24h =
      matchedPool?.buys24h != null && matchedPool.sells24h != null
        ? matchedPool.buys24h + matchedPool.sells24h
        : null;
    const transferFeeBps =
      onChain.transferFeeBps ??
      onChain.extensions.transferFeeConfig?.transferFeeBasisPoints ??
      0;
    const hasTransferHook = Boolean(onChain.extensions.transferHook?.programId);

    const preTradeVerdict = evaluatePreTradeVerdict({
      baseMint: args.mint,
      baseSymbol: coingecko.symbol || symbol || matchedPool?.baseSymbol || null,
      mintAuthorityActive,
      freezeAuthorityActive,
      isToken2022: onChain.tokenProgram === "token-2022",
      hasPermanentDelegate: Boolean(onChain.extensions.permanentDelegate ?? onChain.permanentDelegate),
      transferFeeBps,
      hasTransferHook,
      hasTransferHookAuthority: Boolean(!hasTransferHook && onChain.extensions.transferHook?.authority),
      isPaused: Boolean(onChain.extensions.pausableConfig?.paused),
      defaultAccountStateFrozen: onChain.extensions.defaultAccountState?.toLowerCase() === "frozen",
      hasMintCloseAuthority: Boolean(onChain.extensions.mintCloseAuthority ?? onChain.mintCloseAuthority),
      hasConfigurableTransferFeeAuthority: Boolean(
        transferFeeBps === 0 && onChain.extensions.transferFeeConfig?.configAuthority
      ),
      top10Pct: effectiveTop10Pct,
      tvlUsd: matchedPool?.reserveUsd ?? null,
      volume24hUsd: matchedPool?.volume24hUsd ?? null,
      txns24h: poolTxns24h,
      jupiterImpactPct: matchingJupImpact,
      isHoneypot: coingecko.isHoneypot,
      tradeAmountUsd: matchingJupQuote?.amountUsd ?? 2_000,
    });

    const programTag =
      onChain.tokenProgram === "token-2022"
        ? "Token-2022"
        : onChain.tokenProgram === "spl-token"
          ? "SPL Token"
          : "Unknown Prog";
    const delegateTag = onChain.permanentDelegate ? " · PermanentDelegate ACTIVE" : "";
    const top10Tag = effectiveTop10Pct !== null ? ` · Top-10 ${effectiveTop10Pct.toFixed(1)}%` : "";

    this.finishStep(
      step,
      `${programTag}${delegateTag}${top10Tag} · ${formatPreTradeVerdictHeadline(preTradeVerdict, this.isVi)}`
    );

    return {
      symbol: coingecko.symbol || symbol,
      mint: args.mint,
      tokenProgram: onChain.tokenProgram,
      permanentDelegateActive: Boolean(onChain.permanentDelegate),
      transferFeeBps: onChain.transferFeeBps,
      transferHookActive: Boolean(onChain.transferHook),
      mintAuthorityActive,
      freezeAuthorityActive,
      extensionNames: onChain.extensions.extensionNames,
      top5SupplyPct: onChain.top5SupplyPct,
      top10SupplyPct: effectiveTop10Pct,
      gtScore: coingecko.gtScore,
      gtVerified: coingecko.gtVerified,
      isHoneypot: coingecko.isHoneypot,
      holdersCount: coingecko.holdersCount,
      categories: coingecko.categories,
      whaleTradesCount: coingecko.whaleTradesCount,
      anomalousTradesCount: coingecko.anomalousTradesCount,
      buyVolumeSharePct: coingecko.buyVolumeSharePct,
      unifiedRiskScore: unified.riskScore,
      unifiedVerdict: unified.verdict,
      preTradeVerdict,
      criticalAlerts: unified.criticalAlerts.slice(0, 5),
    };
  }

  async checkJupiterExecution(args: {
    outputMint: string;
    amountUsd: number;
    poolReserveUsd: number;
    feeBps?: number;
  }): Promise<Record<string, unknown>> {
    const jupPool =
      this.evidence.poolsByMint?.[args.outputMint] ??
      (this.evidence.primaryPool?.baseMint === args.outputMint
        ? this.evidence.primaryPool
        : null);
    if (!Number.isFinite(args.amountUsd) || args.amountUsd <= 0) return { available: false };
    const normalizedUsd = new Decimal(args.amountUsd).toDecimalPlaces(6, Decimal.ROUND_HALF_UP).toNumber();
    const atoms = new Decimal(normalizedUsd).mul(1e6).toNumber();
    if (!Number.isSafeInteger(atoms) || atoms <= 0) return { available: false };
    const poolReserveUsd = args.poolReserveUsd;
    const feeBps = jupPool ? effectiveFeeBps(jupPool) ?? undefined : args.feeBps;
    const step = this.startStep(
      "check_jupiter_execution",
      this.isVi
        ? `Báo giá Jupiter: Mô phỏng lệnh ${formatUsdCompact(normalizedUsd)} & trượt giá AMM`
        : `Jupiter Live Quote: Simulating ${formatUsdCompact(normalizedUsd)} swap & AMM slippage`
    );

    const intent = { inputMint: USDC_MINT, outputMint: args.outputMint, amountRaw: String(atoms), slippageBps: 50 };
    const bundle = await fetchJupiterDirectSwapQuote({ ...intent, inputDecimals: 6, poolReserveUsd, feeBps }).catch(() => null);
    const live = plannerBuyQuote(bundle, args.outputMint, normalizedUsd);
    if (!bundle || !live) {
      this.finishStep(step, this.isVi ? "Chưa có báo giá Jupiter khớp lệnh" : "No matching Jupiter quote", false);
      return { available: false };
    }
    const jupImpact = live.jupiterPriceImpactPct;
    const singleImpact = bundle.quote.singlePoolImpactPct;
    const recommendedSplits =
      jupImpact >= 1.0
        ? clamp(Math.ceil(jupImpact / 0.45), 2, 10)
        : jupImpact >= 0.5 && singleImpact !== null && singleImpact >= 1.2
          ? clamp(Math.ceil(jupImpact / 0.35), 2, 6)
          : 1;

    const jupRecord = { ...bundle, recommendedSplits };
    if (!this.evidence.jupiterByMint) this.evidence.jupiterByMint = {};
    this.evidence.jupiterByMint[args.outputMint] = jupRecord;
    if (
      !this.evidence.primaryPool ||
      this.evidence.primaryPool.baseMint === args.outputMint ||
      (jupPool && jupPool.baseMint === args.outputMint)
    ) {
      this.evidence.jupiter = jupRecord;
    }
    const matchedRisk =
      this.evidence.risksByMint?.[args.outputMint] ??
      (this.evidence.risk?.mint === args.outputMint ? this.evidence.risk : null);
    if (matchedRisk) {
      matchedRisk.unified = evaluateUnifiedSolanaRisk(
        matchedRisk.onChain,
        matchedRisk.coingecko,
        { jupiterImpactPct: jupImpact },
      );
    }

    const jupPoolTxns24h =
      jupPool?.buys24h != null && jupPool.sells24h != null
        ? jupPool.buys24h + jupPool.sells24h
        : null;
    const jupFeeBps =
      matchedRisk?.onChain.transferFeeBps ??
      matchedRisk?.onChain.extensions.transferFeeConfig?.transferFeeBasisPoints ??
      0;
    const jupHasHook = Boolean(matchedRisk?.onChain.extensions.transferHook?.programId);
    const preTradeVerdict = evaluatePreTradeVerdict({
      baseMint: args.outputMint,
      baseSymbol: matchedRisk?.symbol ?? jupPool?.baseSymbol ?? null,
      mintAuthorityActive: matchedRisk
        ? matchedRisk.onChain.ok
          ? Boolean(matchedRisk.onChain.mintAuthority)
          : parseCoinGeckoAuthorityFlag(matchedRisk.coingecko.mintAuthority)
        : null,
      freezeAuthorityActive: matchedRisk
        ? matchedRisk.onChain.ok
          ? Boolean(matchedRisk.onChain.freezeAuthority)
          : parseCoinGeckoAuthorityFlag(matchedRisk.coingecko.freezeAuthority)
        : null,
      isToken2022: matchedRisk?.onChain.tokenProgram === "token-2022",
      hasPermanentDelegate: Boolean(
        matchedRisk?.onChain.extensions.permanentDelegate ?? matchedRisk?.onChain.permanentDelegate
      ),
      transferFeeBps: jupFeeBps,
      hasTransferHook: jupHasHook,
      hasTransferHookAuthority: Boolean(
        !jupHasHook && matchedRisk?.onChain.extensions.transferHook?.authority
      ),
      isPaused: Boolean(matchedRisk?.onChain.extensions.pausableConfig?.paused),
      defaultAccountStateFrozen:
        matchedRisk?.onChain.extensions.defaultAccountState?.toLowerCase() === "frozen",
      hasMintCloseAuthority: Boolean(
        matchedRisk?.onChain.extensions.mintCloseAuthority ?? matchedRisk?.onChain.mintCloseAuthority
      ),
      hasConfigurableTransferFeeAuthority: Boolean(
        jupFeeBps === 0 && matchedRisk?.onChain.extensions.transferFeeConfig?.configAuthority
      ),
      top10Pct: matchedRisk?.effectiveTop10Pct ?? null,
      tvlUsd: poolReserveUsd,
      volume24hUsd: jupPool?.volume24hUsd ?? null,
      txns24h: jupPoolTxns24h,
      jupiterImpactPct: jupImpact,
      isHoneypot: matchedRisk?.coingecko.isHoneypot ?? null,
      tradeAmountUsd: normalizedUsd,
    });

    this.finishStep(
      step,
      `Jupiter ${jupImpact.toFixed(2)}% vs Single-Pool ${singleImpact === null ? "—" : singleImpact.toFixed(2) + "%"} (${bundle.quote.verdict}${recommendedSplits > 1 ? ` · Split ${recommendedSplits}x` : ""})`
    );

    return {
      source: bundle.quote.source,
      amountUsd: normalizedUsd,
      jupiterPriceImpactPct: jupImpact,
      singlePoolImpactPct: singleImpact,
      slippageSavingsPct: bundle.quote.slippageSavingsPct,
      slippageSavingsUsd: bundle.quote.slippageSavingsUsd,
      verdict: bundle.quote.verdict,
      verdictDetail: bundle.quote.verdictDetail,
      dexLabels: bundle.quote.dexLabels,
      hopCount: bundle.quote.routePlan.length,
      recommendedSplits,
      preTradeVerdict,
      comparisonCurve: bundle.comparisonCurve.map((pt) => ({
        sizeUsd: pt.orderSizeUsd,
        jupiterImpactPct: pt.jupiterPriceImpactPct,
        singlePoolImpactPct: pt.singlePoolImpactPct,
      })),
    };
  }

  async observe<T>(tool: string, label: string, task: () => Promise<T>): Promise<T | null> {
    const step = this.startStep(tool, label);
    const [result] = await Promise.allSettled([Promise.resolve().then(task)]);
    const available = result.status === "fulfilled" && result.value != null;
    this.finishStep(step, available ? label : (this.isVi ? "Chưa có dữ liệu" : "Unavailable"), available);
    return available ? result.value : null;
  }

  async loadLpReplay(pool: SolanaPool, requestedDays?: number) {
    const pair = `${pool.baseSymbol}/${pool.quoteSymbol}`;
    const step = this.startStep("lp_price_replay", this.isVi
      ? `Đối chiếu nến ${pair} và giá USD cùng thời điểm`
      : `Matching ${pair} candles with USD marks`);
    const { candles, market, source } = await fetchLpReplay(pool, Date.now(), requestedDays);
    const issue = !isReplayProvider(source) ? source : candles.length < 2 ? "unavailable"
      : replayEvidenceIssue(market, candles, source);
    this.evidence.ohlcvMarket = market;
    this.evidence.ohlcvSource = issue ?? source;
    this.evidence.ohlcvCandles = issue ? [] : candles;
    this.finishStep(step, issue
      ? unavailableReplay(issue, this.isVi, market)
      : `${source} · ${candles.length} × ${market.intervalSeconds / 3600}h · ${pool.dexId}`, !issue);
  }

  async analyzeOhlcvVolatility90d(args: {
    poolAddress: string;
    spotPrice?: number;
    capitalUsd?: number;
  }): Promise<Record<string, unknown>> {
    const spot =
      args.spotPrice && args.spotPrice > 0
        ? args.spotPrice
        : this.evidence.primaryPool?.priceUsd ?? 0;

    const cgLabel = this.cgProviderLabel();
    const step = this.startStep(
      "analyze_ohlcv_volatility_90d",
      this.isVi
        ? `${cgLabel} OHLCV: Ước tính biến động, phân vị lợi suất 5% và biên CLMM`
        : `${cgLabel} OHLCV: Estimating volatility, fifth percentile of returns and CLMM range`
    );

    const market = [this.evidence.primaryPool, ...this.evidence.pools].find(p => p?.address === args.poolAddress)
      ?? await resolvePoolByAddress(args.poolAddress);
    const { candles, source, stale, unavailableReason } = await fetchPoolOhlcv90d(args.poolAddress, market ?? undefined);
    const analysis = stale ? null : observedVolatility(args.poolAddress, market?.priceUsd ?? spot, candles, source);
    const effectiveSource = analysis ? source : unavailableReason ?? "unavailable";
    this.evidence.volatility = analysis;
    this.evidence.ohlcvCandles = candles.map((c) => ({
      t: c.timestamp,
      d: c.dateLabel,
      c: c.close,
      h: c.high,
      l: c.low,
    }));
    this.evidence.ohlcvSource = stale ? `${effectiveSource} (cached)` : effectiveSource;

    if (!analysis) {
      this.finishStep(step, this.isVi ? "Chưa đủ dữ liệu biến động" : "Volatility history unavailable", false);
      return { available: false, source: effectiveSource, candleCount: candles.length };
    }
    this.finishStep(
      step,
      `${analysis.candleCount} × ${analysis.intervalSeconds / 3600}h OHLCV · σ ${analysis.sigmaAnnualPct}%/yr · ${this.isVi ? "P5 lợi suất mỗi nến" : "P5 return per bar"} ${analysis.var95Pct}% · ${this.isVi ? "Nến thấp nhất" : "Worst bar return"} ${analysis.worstBarReturnPct}% · Range [${analysis.suggestedRangeMinPct}%, +${analysis.suggestedRangeMaxPct}%]`
    );

    return {
      ...analysis,
      source: effectiveSource,
      isSyntheticFallback: analysis.isSyntheticFallback,
      capitalUsd: args.capitalUsd ?? 5000,
    };
  }

  async scanMultiPoolStrategies(args: {
    capitalUsd?: number;
    maxLossUsd?: number;
    horizonDays?: number;
    preferredDex?: "orca" | "raydium" | "meteora";
    bannedDexes?: ReadonlyArray<"orca" | "raydium" | "meteora">;
  }): Promise<MultiPoolScanEvidence | null> {
    const capitalUsd = Math.max(1, args.capitalUsd ?? 3_000);
    const cgLabel = this.cgProviderLabel();
    const step = this.startStep(
      "scan_multi_pool_strategies",
      this.isVi
        ? `${cgLabel} + Jupiter: Quét đa pool Crypto & RWA cùng nến 90 ngày`
        : `${cgLabel} + Jupiter: Scanning Crypto & RWA Solana pools with 90d OHLCV`
    );

    const [topRes, rwaRes] = await Promise.all([
      fetchSolanaPools("", "top-solana"),
      fetchSolanaPools("", "rwa"),
    ]);

    const allRaw = [...topRes.pools, ...rwaRes.pools];
    const isCleanTopPool = (p: SolanaPool) =>
      !(p.suspiciousFlags && p.suspiciousFlags.length > 0) &&
      p.reserveUsd >= 350_000 &&
      p.healthScore != null && p.healthScore >= 60;
    const cleanTop = (topRes.stale ? [] : topRes.pools).filter(isCleanTopPool);
    const freshRwa = rwaRes.stale ? [] : rwaRes.pools;
    const goldReserves = freshRwa
      .filter(p => isTrustedPoolForBaseSymbol(p, "PAXG") && Number.isFinite(p.reserveUsd))
      .map(p => p.reserveUsd);
    const cleanRwa = freshRwa.filter(
      (p) =>
        !(p.suspiciousFlags && p.suspiciousFlags.length > 0) &&
        p.reserveUsd >= MIN_RWA_RESERVE_USD,
    );
    const filteredOutCount = Math.max(
      0,
      allRaw.length - (cleanTop.length + cleanRwa.length),
    );

    cachePools([...cleanTop, ...cleanRwa]);

    const dexAllowed = (p: SolanaPool) => {
      const venue = clmmVenue(p.dexId);
      if (args.preferredDex && venue !== args.preferredDex) return false;
      if (args.bannedDexes?.length && venue && args.bannedDexes.includes(venue)) return false;
      return true;
    };
    const pickSolPool = (candidates: SolanaPool[]) =>
      candidates.find(
        (p) =>
          isTrustedPoolForBaseSymbol(p, "SOL") &&
          p.quoteSymbol.toUpperCase() === "USDC" &&
          dexAllowed(p) &&
          verifiedClmm(p, SOL_MINT, USDC_MINT),
      ) ??
      candidates.find(
        (p) =>
          isTrustedPoolForBaseSymbol(p, "SOL") &&
          (args.preferredDex
            ? p.quoteSymbol.toUpperCase() === "USDC"
            : USD_PEGGED_SYMBOLS.has(p.quoteSymbol.toUpperCase())) &&
          dexAllowed(p),
      ) ??
      null;

    let solPool = pickSolPool(cleanTop);
    if (!solPool && (args.preferredDex || args.bannedDexes?.length)) {
      const solDirectRes = await fetchSolanaPools("SOL", "top-solana");
      const cleanDirect = (solDirectRes.stale ? [] : solDirectRes.pools).filter(isCleanTopPool);
      if (cleanDirect.length > 0) {
        cachePools(cleanDirect);
        solPool = pickSolPool(cleanDirect);
      }
    }

    // Zero-mock guard: when upstream CoinGecko fails on empty cache, never throw
    // TypeError on undefined solPool or invent hardcoded fallback pools.
    if (!solPool) {
      this.finishStep(
        step,
        this.isVi
          ? "Không thể tải danh sách pool CoinGecko trực tiếp (0 pool khả dụng)"
          : "Live CoinGecko Solana pools temporarily unavailable (0 pools returned)",
      );
      return null;
    }

    const secondaryPool =
      cleanTop.find(
        (p) =>
          p.address !== solPool.address &&
          !["SOL", "WSOL"].includes(p.baseSymbol.toUpperCase()) &&
          !USD_PEGGED_SYMBOLS.has(p.baseSymbol.toUpperCase()) &&
          (p.quoteSymbol.toUpperCase() === "SOL" || USD_PEGGED_SYMBOLS.has(p.quoteSymbol.toUpperCase())),
      ) ?? null;

    const goldPool =
      cleanRwa.find((p) => isTrustedPoolForBaseSymbol(p, "PAXG")) ?? null;
    const equityPool =
      cleanRwa.find((p) => isTrustedPoolForBaseSymbol(p, "NVDAX")) ?? null;

    const readFreshSeries = async (pool: SolanaPool) => {
      const result = await fetchPoolOhlcv90d(pool.address, pool, true);
      return result.stale ? { candles: [], source: "fallback" as const } : result;
    };
    const [solOhlcv, secOhlcv, goldOhlcv, jupBundle] = await Promise.all([
      readFreshSeries(solPool),
      secondaryPool
        ? readFreshSeries(secondaryPool)
        : Promise.resolve({ candles: [], source: "fallback" as const }),
      goldPool
        ? readFreshSeries(goldPool)
        : Promise.resolve({ candles: [], source: "fallback" as const }),
      fetchJupiterLiveQuote({
        outputMint: solPool.baseMint,
        amountUsd: capitalUsd,
        poolReserveUsd: solPool.reserveUsd,
        feeBps: effectiveFeeBps(solPool) ?? undefined,
      }).catch(() => null),
    ]);

    const buildCandidate = (
      pool: SolanaPool,
      category: MultiPoolScanCandidate["category"],
      candles: Array<{ close: number; timestamp?: number }>,
      source: string,
    ): MultiPoolScanCandidate => {
      const vol = observedVolatility(
        pool.address,
        pool.priceUsd,
        candles,
        source,
      );
      const baseApr = Math.max(0, Math.min(pool.estimatedBaseApr || 0, 450));
      const wide = computeClmmSmoothEffectiveApr({
        spotPrice: pool.priceUsd,
        lowerPrice: pool.priceUsd * 0.65,
        upperPrice: pool.priceUsd * 1.35,
        baseAprPct: baseApr,
      }).effectiveAprPct;
      const mid = computeClmmSmoothEffectiveApr({
        spotPrice: pool.priceUsd,
        lowerPrice: pool.priceUsd * 0.78,
        upperPrice: pool.priceUsd * 1.22,
        baseAprPct: baseApr,
      }).effectiveAprPct;
      const tight = computeClmmSmoothEffectiveApr({
        spotPrice: pool.priceUsd,
        lowerPrice: pool.priceUsd * 0.88,
        upperPrice: pool.priceUsd * 1.12,
        baseAprPct: baseApr,
      }).effectiveAprPct;

      return {
        pool,
        category,
        sigmaAnnualPct: vol?.sigmaAnnualPct ?? null,
        maxDrawdown90dPct: vol?.maxDrawdown90dPct ?? null,
        smoothAprWidePct: Number(wide.toFixed(1)),
        smoothAprMidPct: Number(mid.toFixed(1)),
        smoothAprTightPct: Number(tight.toFixed(1)),
      };
    };

    const primaryCrypto = buildCandidate(
      solPool,
      "crypto-major",
      solOhlcv.candles,
      solOhlcv.source,
    );
    const secondaryCrypto = secondaryPool
      ? buildCandidate(
          secondaryPool,
          "crypto-eco",
          secOhlcv.candles,
          secOhlcv.source,
        )
      : null;
    const goldRwa = goldPool
      ? buildCandidate(goldPool, "rwa-gold", goldOhlcv.candles, goldOhlcv.source)
      : null;
    const equityRwa = equityPool
      ? {
          ...buildCandidate(equityPool, "rwa-equity", [], "fallback"),
          isSyntheticFallback: true,
        }
      : null;

    const solCandles90d = solOhlcv.candles.map((c) => ({
      t: c.timestamp,
      d: c.dateLabel,
      c: c.close,
      h: c.high,
      l: c.low,
    }));
    const goldCandles90d = goldOhlcv.candles.map((c) => ({
      t: c.timestamp,
      c: c.close,
    }));

    const scan: MultiPoolScanEvidence = {
      goldReserveUsd: goldReserves.length ? Math.max(...goldReserves) : null,
      primaryCrypto,
      secondaryCrypto,
      goldRwa,
      equityRwa,
      scannedCount: allRaw.length,
      filteredOutCount,
      jupiterSlippagePct: plannerBuyQuote(jupBundle, solPool.baseMint, capitalUsd)?.jupiterPriceImpactPct ?? null,
      solCandles90d,
      goldCandles90d,
      ohlcvSource: solOhlcv.source,
    };

    this.evidence.primaryPool = solPool;
    this.evidence.pools = cleanTop.length > 0 ? cleanTop : topRes.pools;
    this.evidence.volatility = observedVolatility(
      solPool.address,
      solPool.priceUsd,
      solOhlcv.candles,
      solOhlcv.source,
    );
    this.evidence.ohlcvCandles = solCandles90d;
    this.evidence.ohlcvSource = solOhlcv.source;
    this.evidence.goldOhlcvCandles = goldCandles90d;
    this.evidence.jupiter = jupBundle && plannerBuyQuote(jupBundle, solPool.baseMint, capitalUsd)
      ? { ...jupBundle, recommendedSplits: 1 } : null;
    this.evidence.multiPoolScan = scan;

    const scannedLabels = [
      `${primaryCrypto.pool.baseSymbol}/${primaryCrypto.pool.quoteSymbol}`,
      secondaryCrypto
        ? `${secondaryCrypto.pool.baseSymbol}/${secondaryCrypto.pool.quoteSymbol}`
        : null,
      goldRwa ? "PAXG Gold" : null,
    ]
      .filter(Boolean)
      .join(" · ");

    this.finishStep(
      step,
      `Scanned ${allRaw.length} pools (filtered ${filteredOutCount} risky) → ${scannedLabels} · σ=${primaryCrypto.sigmaAnnualPct === null ? "N/A" : primaryCrypto.sigmaAnnualPct + "%"} · Jupiter ${scan.jupiterSlippagePct === null ? "N/A" : scan.jupiterSlippagePct + "%"}`,
    );

    return scan;
  }

  async auditWalletSurgery(args: {
    address?: string;
    label?: string;
    portfolioOverride?: SolanaWalletPortfolio | null;
  }) {
    const targetLabel =
      args.label ||
      (args.portfolioOverride
        ? this.isVi
          ? "Ví Demo $1K"
          : "Demo $1K"
        : args.address === "86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY"
          ? "toly.sol"
          : args.address
            ? `${args.address.slice(0, 4)}…${args.address.slice(-4)}`
            : "toly.sol");

    const cgLabel = this.cgProviderLabel();
    const step = this.startStep(
      "audit_wallet_surgery",
      this.isVi
        ? `Solana RPC + Jupiter: Tái cân bằng ${targetLabel}, kiểm tra Token-2022 & trượt giá thoát lệnh`
        : `Solana RPC + ${cgLabel} + Jupiter: Auditing ${targetLabel} holdings, Token-2022 & exit slippage`,
    );

    const report = await runWalletSurgeryAudit({
      address: args.address,
      label: targetLabel,
      portfolioOverride: args.portfolioOverride,
    });

    this.evidence.walletSurgery = report;
    if (report.solCandles90d.length >= 3) {
      this.evidence.ohlcvCandles = report.solCandles90d;
      this.evidence.ohlcvSource = report.ohlcvSource ?? "fallback";
    }
    if (report.goldCandles90d.length >= 2) {
      this.evidence.goldOhlcvCandles = report.goldCandles90d;
    }

    this.finishStep(
      step,
      report.riskySharePct == null || report.ledger?.readOnly ? `${report.label} · ${report.ledger?.partial || report.riskySharePct == null ? "Partial valuation" : "Net equity"} ${formatUsdCompact(report.totalValueUsd)} · read only` :
      `${report.label}: ${formatUsdCompact(report.totalValueUsd)} across ${report.tokenCount} tokens · Risky ${report.riskySharePct.toFixed(0)}% · ${report.token2022Count} Token-2022 · ${report.redFlagCount} alerts`,
    );

    return report;
  }
}
