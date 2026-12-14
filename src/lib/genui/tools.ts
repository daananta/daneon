import { effectiveFeeBps, verifiedClmm } from "@/lib/market-risk/pool-fees";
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
import {
  parseAndNormalizeGenUiAppSpec,
  type GenUiAppSpec,
} from "@/lib/genui-engine";
import {
  computeClmmSmoothEffectiveApr,
  computeQuantMath,
  type QuantMathInput,
  type QuantMathMode,
} from "@/lib/harness/quant-calculator";
import { verifyGenUiSpecMath } from "@/lib/harness/math-verifier";
import { recordSessionCalculation } from "@/lib/harness/session-store";
import { setBoundedMap } from "@/lib/rate-limit";
import {
  KNOWN_SOL_DOMAINS,
  isValidSolanaPubkey,
  type SolanaWalletPortfolio,
} from "@/lib/solana-wallet-client";
import { runWalletSurgeryAudit } from "@/lib/solana-wallet-surgery";
import { clampNum as clamp } from "@/lib/strategy-ir/formula-helpers";
import { isGoldRwaAsset } from "@/lib/strategy-ir/assets";

function isRwaTokenSymbol(sym?: string | null): boolean {
  if (!sym) return false;
  const upper = sym.trim().toUpperCase();
  return isGoldRwaAsset(upper) || ["NVDAX", "AAPLX", "TSLAX", "SPYX", "GOOGLX", "ONDO", "USDY"].includes(upper);
}
import type {
  GatheredEvidence,
  MultiPoolScanCandidate,
  MultiPoolScanEvidence,
  OpenAiToolCall,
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
    setBoundedMap(
      poolMetadataStore,
      key,
      { data, expiresAt: Date.now() + POOL_METADATA_CACHE_TTL_MS },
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

const GOLD_OR_RWA_QUOTE_RE = /^(?:xaut0?|paxg|nvdax|aaplx|tslax|spyx|googlx)$/i;
const USD_STABLE_QUOTE_SYMBOLS = new Set(["USDC", "USDT", "PYUSD", "USDG", "USDY"]);

export function isCrossAssetGoldOrRwaQuotedPool(pool: SolanaPool): boolean {
  return GOLD_OR_RWA_QUOTE_RE.test((pool.quoteSymbol || "").trim());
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
  if (isCrossAssetGoldOrRwaQuotedPool(pool) && !GOLD_OR_RWA_QUOTE_RE.test(target)) {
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
  const stable = (p: SolanaPool) => Number(USD_STABLE_QUOTE_SYMBOLS.has(p.quoteSymbol.toUpperCase()));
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

function humanizeQuantMathMode(mode: QuantMathMode, isVi: boolean): string {
  switch (mode) {
    case "borrow_liquidation":
      return isVi ? "Vay & Thanh lý Kamino" : "Kamino Borrow & Liquidation";
    case "clmm_lp":
      return "CLMM LP";
    case "dca_vs_savings":
      return isVi ? "DCA so với Tiết kiệm" : "DCA vs Savings";
    case "spot_lp_split":
      return isVi ? "Phân bổ Spot & LP" : "Spot + LP Split";
    case "rwa_yield":
      return isVi ? "Lợi suất RWA & Vàng" : "RWA & Gold Yield";
    default:
      return "DeFi Quant";
  }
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
      const top = await fetchSolanaPools("", "top-solana");
      source = top.source;
      const solBase = (top.stale ? [] : top.pools).filter((p) => isTrustedPoolForBaseSymbol(p, "SOL"));
      const solUsd = solBase.filter((p) =>
        USD_STABLE_QUOTE_SYMBOLS.has(p.quoteSymbol.toUpperCase())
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
        const aUsd = USD_STABLE_QUOTE_SYMBOLS.has(a.quoteSymbol.toUpperCase()) ? 1 : 0;
        const bUsd = USD_STABLE_QUOTE_SYMBOLS.has(b.quoteSymbol.toUpperCase()) ? 1 : 0;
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
    const amountUsd = args.amountUsd;
    const atoms = Math.round(amountUsd * 1e6);
    if (!Number.isSafeInteger(atoms) || atoms <= 0 || atoms / 1e6 !== amountUsd) return { available: false };
    const poolReserveUsd = args.poolReserveUsd;
    const feeBps = jupPool ? effectiveFeeBps(jupPool) ?? undefined : args.feeBps;
    const step = this.startStep(
      "check_jupiter_execution",
      this.isVi
        ? `Báo giá Jupiter: Mô phỏng lệnh ${formatUsdCompact(amountUsd)} & trượt giá AMM`
        : `Jupiter Live Quote: Simulating ${formatUsdCompact(amountUsd)} swap & AMM slippage`
    );

    const intent = { inputMint: USDC_MINT, outputMint: args.outputMint, amountRaw: String(atoms), slippageBps: 50 };
    const bundle = await fetchJupiterDirectSwapQuote({ ...intent, inputDecimals: 6, poolReserveUsd, feeBps }).catch(() => null);
    const live = plannerBuyQuote(bundle, args.outputMint, amountUsd);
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
      tradeAmountUsd: amountUsd,
    });

    this.finishStep(
      step,
      `Jupiter ${jupImpact.toFixed(2)}% vs Single-Pool ${singleImpact === null ? "—" : singleImpact.toFixed(2) + "%"} (${bundle.quote.verdict}${recommendedSplits > 1 ? ` · Split ${recommendedSplits}x` : ""})`
    );

    return {
      source: bundle.quote.source,
      amountUsd,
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
    const cleanTop = (topRes.stale ? [] : topRes.pools).filter(
      (p) =>
        !(p.suspiciousFlags && p.suspiciousFlags.length > 0) &&
        p.reserveUsd >= 350_000 &&
        p.healthScore != null && p.healthScore >= 60,
    );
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

    const solPool =
      cleanTop.find((p) => isTrustedPoolForBaseSymbol(p, "SOL") &&
        p.quoteSymbol.toUpperCase() === "USDC" && verifiedClmm(p, SOL_MINT, USDC_MINT)) ??
      cleanTop.find(
        (p) =>
          isTrustedPoolForBaseSymbol(p, "SOL") &&
          ["USDC", "USDT", "PYUSD"].includes(p.quoteSymbol.toUpperCase()),
      ) ??
      null;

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
          !["SOL", "WSOL", "USDC", "USDT", "PYUSD"].includes(
            p.baseSymbol.toUpperCase(),
          ) &&
          ["USDC", "SOL", "USDT"].includes(p.quoteSymbol.toUpperCase()),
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

  runQuantMath(args: QuantMathInput): Record<string, unknown> {
    const modeLabel = humanizeQuantMathMode(args.mode, this.isVi);
    const step = this.startStep(
      "compute_quant_math",
      this.isVi
        ? `Bộ máy Toán Định lượng: Tính chính xác công thức ${modeLabel}`
        : `Quant Math Engine: Computing exact ${modeLabel} financial formulas`,
    );
    const enriched: QuantMathInput = {
      ...args,
      spotPrice: args.spotPrice ?? this.evidence.primaryPool?.priceUsd,
      baseAprPct: args.baseAprPct ?? this.evidence.primaryPool?.estimatedBaseApr ?? undefined,
    };
    const result = computeQuantMath(enriched);
    if (this.sessionId) {
      recordSessionCalculation(
        this.sessionId,
        result.mode,
        result.summary,
        result.metrics,
      );
    }
    this.finishStep(step, result.summary);
    return {
      mode: result.mode,
      summary: result.summary,
      metrics: result.metrics,
      ...(result.scenarios ? { scenarios: result.scenarios } : {}),
      formulasUsed: result.formulasUsed,
    };
  }

  runVerifyFormulaSpec(
    rawSpec: unknown,
    repaired = false,
  ): {
    verified: boolean;
    checksPassed: number;
    checksTotal: number;
    boundaryPointsTested: number;
    issues: string[];
    repaired: boolean;
    engine: "ast-boundary-verifier-v1";
    verifiedAt: number;
    normalizedSpec: GenUiAppSpec | null;
  } {
    const step = this.startStep(
      "verify_formula_spec",
      this.isVi
        ? "Kiểm chứng AST Toán học: Quét 5 bước biên & tỷ lệ %"
        : "AST Math Verifier: Running 5-stage boundary & %-scale audit",
    );
    const normalized = parseAndNormalizeGenUiAppSpec(rawSpec);
    if (!normalized) {
      const failed = {
        verified: false,
        checksPassed: 0,
        checksTotal: 5,
        boundaryPointsTested: 0,
        issues: ["GenUiAppSpec is missing or malformed"],
        repaired,
        engine: "ast-boundary-verifier-v1" as const,
        verifiedAt: Date.now(),
      };
      this.finishStep(step, "0/5 checks passed · Malformed GenUiAppSpec");
      return { ...failed, normalizedSpec: null };
    }

    const audit = verifyGenUiSpecMath(normalized, this.evidence.primaryPool);
    const summary = audit.verified
      ? `✓ Verified ${audit.checksPassed}/${audit.checksTotal} checks · ${audit.boundaryPointsTested} boundary sweeps · 0 NaN`
      : `${audit.checksPassed}/${audit.checksTotal} checks · ${audit.issues.length} issue(s): ${audit.issues[0] ?? "check failed"}`;
    this.finishStep(step, summary);
    return { ...audit, normalizedSpec: normalized };
  }
}

export const AGENT_TOOLS = [
  {
    type: "function",
    function: {
      name: "search_coingecko_pools",
      description:
        "Search live Solana DEX pools on CoinGecko Pro by token symbol (e.g. 'SOL', 'FIGHT', 'NVDAx', 'PAXG', 'WIF', 'JUP') or preset ('top-solana', 'rwa', 'meme'). Always call this FIRST when analyzing a token.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Token ticker or pool name, e.g. 'SOL', 'FIGHT', 'NVDAx', 'PAXG'.",
          },
          preset: {
            type: "string",
            enum: ["top-solana", "rwa", "meme"],
            description: "Optional market bucket preset.",
          },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "inspect_token_and_onchain_risk",
      description:
        "Run live Solana Mainnet RPC bytecode inspection (SPL Token vs Token-2022 extensions: PermanentDelegate, TransferFee, TransferHook, Mint/Freeze authority, Top-10 holders) in parallel with CoinGecko Pro GT Score & whale/anomalous swap tape.",
      parameters: {
        type: "object",
        properties: {
          mint: { type: "string", description: "Solana SPL/Token-2022 base mint address." },
          poolAddress: { type: "string", description: "Solana DEX pool address." },
          symbol: { type: "string", description: "Token ticker symbol." },
        },
        required: ["mint", "poolAddress"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "check_jupiter_execution",
      description:
        "Fetch a real live Jupiter v1 multi-hop swap quote for USDC -> outputMint and compare Jupiter priceImpactPct vs single-pool AMM slippage curve.",
      parameters: {
        type: "object",
        properties: {
          outputMint: { type: "string", description: "Target Solana token mint address." },
          amountUsd: { type: "number", description: "Order capital size in USD." },
          poolReserveUsd: { type: "number", description: "Pool TVL reserve in USD." },
          feeBps: { type: "number", description: "Pool fee tier in basis points (e.g. 25)." },
        },
        required: ["outputMint", "amountUsd", "poolReserveUsd"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "analyze_ohlcv_volatility_90d",
      description:
        "Read available closed daily or 4-hour OHLCV bars. Report source, sample length, intervalSeconds, annualized sigma, 30d modeled band, signed fifth percentile of returns per bar (var95Pct), worstBarReturnPct, sample drawdown and suggested CLMM range.",
      parameters: {
        type: "object",
        properties: {
          poolAddress: { type: "string", description: "Solana DEX pool address." },
          spotPrice: { type: "number", description: "Current spot price in USD." },
          capitalUsd: { type: "number", description: "Capital in USD." },
        },
        required: ["poolAddress", "spotPrice"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "compute_quant_math",
      description:
        "Deterministic closed-form DeFi & quant math calculator. Always use this to verify exact CLMM IL & efficiency, borrow Health Factor & Liquidation Price, DCA vs compounding savings, Spot+LP split PnL, or RWA blended yield before finalizing numbers.",
      parameters: {
        type: "object",
        properties: {
          mode: {
            type: "string",
            enum: [
              "clmm_lp",
              "borrow_liquidation",
              "dca_vs_savings",
              "spot_lp_split",
              "rwa_yield",
            ],
          },
          capitalUsd: { type: "number" },
          spotPrice: { type: "number" },
          horizonDays: { type: "number" },
          rangeMinPct: { type: "number" },
          rangeMaxPct: { type: "number" },
          baseAprPct: { type: "number" },
          collateralQty: { type: "number" },
          collateralPriceUsd: { type: "number" },
          debtUsd: { type: "number" },
          liquidationThreshold: { type: "number" },
          borrowAprPct: { type: "number" },
          yieldAprPct: { type: "number" },
          monthlyWithdrawalUsd: { type: "number" },
          monthlyContributionUsd: { type: "number" },
          months: { type: "number" },
          savingsAprPct: { type: "number" },
          spotWeightPct: { type: "number" },
          tpPct: { type: "number" },
          slPct: { type: "number" },
          lpAprPct: { type: "number" },
          rwaWeightPct: { type: "number" },
          goldWeightPct: { type: "number" },
          usdcWeightPct: { type: "number" },
        },
        required: ["mode"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "scan_multi_pool_strategies",
      description:
        "Scan live CoinGecko Pro top-solana and RWA (PAXG Gold, NVDAx) pools in parallel, filter out risky/spoof tokens, fetch 90-day OHLCV candles and live Jupiter slippage, and return calibrated metrics for 3 loss-budget strategies (Safe / Balanced / Yield).",
      parameters: {
        type: "object",
        properties: {
          capitalUsd: {
            type: "number",
            description: "Total user capital in USD (e.g. 3000).",
          },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "audit_wallet_surgery",
      description:
        "Audit a real Solana wallet (or Demo wallet) via Solana Mainnet RPC + CoinGecko Pro + Jupiter v1: inspect holdings, Token-2022 bytecode flags (PermanentDelegate, Mint/Freeze Authority, TransferFee), live exit slippage, and 90d historical candles for Before->After rebalance.",
      parameters: {
        type: "object",
        properties: {
          address: {
            type: "string",
            description: "Solana wallet public key address (defaults to toly.sol if omitted).",
          },
          label: {
            type: "string",
            description: "Human-readable label for the wallet (e.g. toly.sol).",
          },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "verify_formula_spec",
      description:
        "Run the 5-stage AST boundary & %-scale verifier on a draft GenUiAppSpec JSON before emitting your final answer. Catches missing '/ 100' scaling, divide-by-zero at min bounds, NaN/Infinity, and constant/dead KPIs.",
      parameters: {
        type: "object",
        properties: {
          spec: {
            type: "object",
            description: "Draft GenUiAppSpec JSON object to audit.",
          },
        },
        required: ["spec"],
      },
    },
  },
];

function clampFiniteToolNum(
  raw: unknown,
  fallback: number,
  min: number,
  max: number
): number {
  const n =
    typeof raw === "number"
      ? raw
      : typeof raw === "string" && raw.trim() !== ""
        ? Number(raw)
        : NaN;
  if (!Number.isFinite(n)) return clamp(fallback, min, max);
  return clamp(n, min, max);
}

function clampOptionalToolNum(
  raw: unknown,
  min: number,
  max: number
): number | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const n =
    typeof raw === "number"
      ? raw
      : typeof raw === "string" && raw.trim() !== ""
        ? Number(raw)
        : NaN;
  if (!Number.isFinite(n)) return undefined;
  return clamp(n, min, max);
}

export async function executeToolCall(
  runner: AgentToolRunner,
  tc: OpenAiToolCall,
  context?: { defaultCapitalUsd?: number },
): Promise<Record<string, unknown>> {
  let args: Record<string, unknown> = {};
  try {
    const parsedArgs: unknown = JSON.parse(tc.function.arguments || "{}");
    args =
      parsedArgs && typeof parsedArgs === "object" && !Array.isArray(parsedArgs)
        ? (parsedArgs as Record<string, unknown>)
        : {};
  } catch {
    args = {};
  }

  try {
    switch (tc.function.name) {
      case "search_coingecko_pools":
        return await runner.searchCoinGeckoPools({
          query: typeof args.query === "string" ? args.query : undefined,
          preset:
            args.preset === "top-solana" || args.preset === "rwa" || args.preset === "meme"
              ? args.preset
              : undefined,
        });

      case "inspect_token_and_onchain_risk": {
        const rawMint = typeof args.mint === "string" ? args.mint.trim() : "";
        const rawPool = typeof args.poolAddress === "string" ? args.poolAddress.trim() : "";
        const mint = isValidSolanaPubkey(rawMint)
          ? rawMint
          : runner.evidence.primaryPool?.baseMint &&
              isValidSolanaPubkey(runner.evidence.primaryPool.baseMint)
            ? runner.evidence.primaryPool.baseMint
            : "";
        const poolAddress = isValidSolanaPubkey(rawPool)
          ? rawPool
          : runner.evidence.primaryPool?.address &&
              isValidSolanaPubkey(runner.evidence.primaryPool.address)
            ? runner.evidence.primaryPool.address
            : "";
        if (!mint) {
          return { error: "Invalid Solana mint address (expected 32–44 Base58 characters)" };
        }
        return await runner.inspectTokenAndOnChainRisk({
          mint,
          poolAddress,
          symbol: typeof args.symbol === "string" ? args.symbol : undefined,
        });
      }

      case "check_jupiter_execution": {
        const rawOutMint = typeof args.outputMint === "string" ? args.outputMint.trim() : "";
        const outputMint = isValidSolanaPubkey(rawOutMint)
          ? rawOutMint
          : runner.evidence.primaryPool?.baseMint &&
              isValidSolanaPubkey(runner.evidence.primaryPool.baseMint)
            ? runner.evidence.primaryPool.baseMint
            : "";
        if (!outputMint) {
          return { error: "Invalid Solana outputMint address (expected 32–44 Base58 characters)" };
        }
        return await runner.checkJupiterExecution({
          outputMint,
          amountUsd: clampFiniteToolNum(
            args.amountUsd,
            context?.defaultCapitalUsd ?? 2_000,
            1,
            10_000_000
          ),
          poolReserveUsd: clampFiniteToolNum(
            args.poolReserveUsd,
            runner.evidence.primaryPool?.reserveUsd ?? 250_000,
            0,
            50_000_000_000
          ),
          feeBps: clampOptionalToolNum(args.feeBps, 0, 1_000),
        });
      }

      case "analyze_ohlcv_volatility_90d": {
        const rawPool = typeof args.poolAddress === "string" ? args.poolAddress.trim() : "";
        const poolAddress = isValidSolanaPubkey(rawPool)
          ? rawPool
          : runner.evidence.primaryPool?.address &&
              isValidSolanaPubkey(runner.evidence.primaryPool.address)
            ? runner.evidence.primaryPool.address
            : "";
        if (!poolAddress) {
          return { error: "Invalid Solana poolAddress (expected 32–44 Base58 characters)" };
        }
        return await runner.analyzeOhlcvVolatility90d({
          poolAddress,
          spotPrice: clampFiniteToolNum(
            args.spotPrice,
            runner.evidence.primaryPool?.priceUsd ?? 100,
            1e-12,
            10_000_000
          ),
          capitalUsd: clampOptionalToolNum(args.capitalUsd, 1, 100_000_000),
        });
      }

      case "compute_quant_math": {
        const modeRaw = String(args.mode || "clmm_lp");
        const validModes: QuantMathMode[] = [
          "clmm_lp",
          "borrow_liquidation",
          "dca_vs_savings",
          "spot_lp_split",
          "rwa_yield",
        ];
        const mode: QuantMathMode = validModes.includes(modeRaw as QuantMathMode)
          ? (modeRaw as QuantMathMode)
          : "clmm_lp";
        const numOpt = (k: string, min: number, max: number): number | undefined =>
          clampOptionalToolNum(args[k], min, max);
        const clampedRangePct = numOpt("rangePct", 1, 95);
        return runner.runQuantMath({
          mode,
          capitalUsd: numOpt("capitalUsd", 1, 100_000_000),
          spotPrice: numOpt("spotPrice", 1e-12, 10_000_000),
          horizonDays: numOpt("horizonDays", 1, 3_650),
          rangeMinPct: numOpt("rangeMinPct", -95, 500) ?? (clampedRangePct !== undefined ? -clampedRangePct : undefined),
          rangeMaxPct: numOpt("rangeMaxPct", -95, 500) ?? clampedRangePct,
          baseAprPct: numOpt("baseAprPct", 0, 1_000),
          collateralQty: numOpt("collateralQty", 0, 1e12),
          collateralPriceUsd: numOpt("collateralPriceUsd", 1e-12, 10_000_000),
          debtUsd: numOpt("debtUsd", 0, 100_000_000),
          liquidationThreshold: numOpt("liquidationThreshold", 0.1, 100),
          borrowAprPct: numOpt("borrowAprPct", 0, 500),
          yieldAprPct: numOpt("yieldAprPct", 0, 1_000),
          monthlyWithdrawalUsd: numOpt("monthlyWithdrawalUsd", 0, 10_000_000),
          monthlyContributionUsd: numOpt("monthlyContributionUsd", 0, 10_000_000),
          months: numOpt("months", 1, 120),
          savingsAprPct: numOpt("savingsAprPct", 0, 100),
          spotWeightPct: numOpt("spotWeightPct", 0, 100),
          tpPct: numOpt("tpPct", -95, 10_000),
          slPct: numOpt("slPct", -99, 100),
          lpAprPct: numOpt("lpAprPct", 0, 1_000),
          rwaWeightPct: numOpt("rwaWeightPct", 0, 100),
          goldWeightPct: numOpt("goldWeightPct", 0, 100),
          usdcWeightPct: numOpt("usdcWeightPct", 0, 100),
        });
      }

      case "scan_multi_pool_strategies": {
        const scan = await runner.scanMultiPoolStrategies({
          capitalUsd: clampFiniteToolNum(
            args.capitalUsd,
            context?.defaultCapitalUsd ?? 3_000,
            1,
            100_000_000
          ),
        });
        if (!scan) {
          return {
            error: "Live CoinGecko Solana pools unavailable right now — please retry.",
            scannedCount: 0,
            filteredOutCount: 0,
          };
        }
        return {
          scannedCount: scan.scannedCount,
          filteredOutCount: scan.filteredOutCount,
          jupiterSlippagePct: scan.jupiterSlippagePct,
          primaryCrypto: {
            symbol: scan.primaryCrypto.pool.baseSymbol,
            priceUsd: scan.primaryCrypto.pool.priceUsd,
            tvlUsd: scan.primaryCrypto.pool.reserveUsd,
            sigmaAnnualPct: scan.primaryCrypto.sigmaAnnualPct,
            smoothAprWidePct: scan.primaryCrypto.smoothAprWidePct,
            smoothAprMidPct: scan.primaryCrypto.smoothAprMidPct,
            smoothAprTightPct: scan.primaryCrypto.smoothAprTightPct,
          },
          secondaryCrypto: scan.secondaryCrypto
            ? {
                symbol: scan.secondaryCrypto.pool.baseSymbol,
                priceUsd: scan.secondaryCrypto.pool.priceUsd,
                tvlUsd: scan.secondaryCrypto.pool.reserveUsd,
                smoothAprMidPct: scan.secondaryCrypto.smoothAprMidPct,
              }
            : null,
          goldRwa: scan.goldRwa
            ? {
                symbol: scan.goldRwa.pool.baseSymbol,
                priceUsd: scan.goldRwa.pool.priceUsd,
                tvlUsd: scan.goldRwa.pool.reserveUsd,
              }
            : null,
          candlesCount: scan.solCandles90d.length,
        };
      }

      case "audit_wallet_surgery": {
        const rawAddr = typeof args.address === "string" ? args.address.trim() : "";
        let resolvedAddr: string | undefined;
        if (rawAddr) {
          const knownDomainAddr = KNOWN_SOL_DOMAINS[rawAddr.toLowerCase()];
          if (knownDomainAddr) {
            resolvedAddr = knownDomainAddr;
          } else if (isValidSolanaPubkey(rawAddr)) {
            resolvedAddr = rawAddr;
          } else {
            return { error: "Invalid Solana wallet address (expected 32–44 Base58 characters or known .sol domain)" };
          }
        }
        const report = await runner.auditWalletSurgery({
          address: resolvedAddr,
          label: typeof args.label === "string" ? args.label : undefined,
        });
        return {
          label: report.label,
          address: report.address,
          totalValueUsd: report.totalValueUsd,
          riskySharePct: report.ledger?.partial ? null : report.riskySharePct,
          tokenCount: report.tokenCount,
          token2022Count: report.token2022Count,
          redFlagCount: report.redFlagCount,
          topRiskSymbol: report.topRiskSymbol,
          maxExitSlippagePct: report.maxExitSlippagePct,
        };
      }

      case "verify_formula_spec": {
        const res = runner.runVerifyFormulaSpec(args.spec ?? args);
        return {
          verified: res.verified,
          checksPassed: res.checksPassed,
          checksTotal: res.checksTotal,
          boundaryPointsTested: res.boundaryPointsTested,
          issues: res.issues,
        };
      }

      default:
        return { error: `Unknown tool: ${tc.function.name}` };
    }
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : "Tool execution failed",
    };
  }
}
