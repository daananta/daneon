import {
  fetchPoolOhlcv90d,
  fetchSolanaPools,
  fetchTokenSafetyAndTrades,
} from "@/lib/coingecko";
import { formatUsdCompact } from "@/lib/format";
import {
  evaluatePreTradeVerdict,
  evaluateUnifiedSolanaRisk,
  fetchJupiterLiveQuote,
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

  const [topRes, rwaRes, memeRes] = await Promise.allSettled([
    fetchSolanaPools("", "top-solana"),
    fetchSolanaPools("", "rwa"),
    fetchSolanaPools("", "meme"),
  ]);

  for (const r of [topRes, rwaRes, memeRes]) {
    if (r.status === "fulfilled") {
      cachePools(r.value.pools);
    }
  }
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
  if (!baseMatches) return false;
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
  if (trusted.length === 0) return null;
  const cleanUsd = trusted.filter(
    (p) =>
      USD_STABLE_QUOTE_SYMBOLS.has((p.quoteSymbol || "").trim().toUpperCase()) &&
      !(p.suspiciousFlags && p.suspiciousFlags.length > 0),
  );
  if (cleanUsd.length > 0) return cleanUsd[0];
  const cleanAny = trusted.filter((p) => !(p.suspiciousFlags && p.suspiciousFlags.length > 0));
  if (cleanAny.length > 0) return cleanAny[0];
  return trusted[0];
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
  spotPrice: number,
  candles: Array<{ close: number; timestamp?: number }>,
  source: string
): VolatilityAnalysis & { isSyntheticFallback: boolean } {
  const validBars = candles
    .filter((c) => Number.isFinite(c.close) && c.close > 0)
    .slice();
  if (
    validBars.length >= 2 &&
    validBars.every((b) => typeof b.timestamp === "number" && Number.isFinite(b.timestamp))
  ) {
    validBars.sort((a, b) => (a.timestamp as number) - (b.timestamp as number));
  }
  const closes = validBars.map((c) => c.close);
  const effectiveSpot = closes[closes.length - 1] ?? (spotPrice > 0 ? spotPrice : 1);
  const isSyntheticSource =
    source === "fallback" || /fallback|synthetic/i.test(source);

  if (closes.length < 3) {
    return {
      poolAddress,
      candleCount: closes.length,
      source: "fallback",
      isSyntheticFallback: true,
      spotPrice: effectiveSpot,
      sigmaDailyPct: 4.2,
      sigmaAnnualPct: 80.2,
      band30dPct: 23.0,
      var95Pct: -6.9,
      maxDrawdown90dPct: -18.5,
      periodReturnPct: 0,
      high30d: effectiveSpot * 1.22,
      low30d: effectiveSpot * 0.78,
      suggestedRangeMinPct: -18,
      suggestedRangeMaxPct: 24,
    };
  }

  // Derive actual bar cadence from real timestamps so 4-hour long-tail candles
  // scale daily/annualized volatility accurately (never understated by sqrt(6)).
  const deltasSec: number[] = [];
  for (let i = 1; i < validBars.length; i += 1) {
    const tPrev = validBars[i - 1].timestamp;
    const tCurr = validBars[i].timestamp;
    if (
      typeof tPrev === "number" &&
      typeof tCurr === "number" &&
      Number.isFinite(tPrev) &&
      Number.isFinite(tCurr)
    ) {
      const sPrev = tPrev > 1e12 ? tPrev / 1000 : tPrev;
      const sCurr = tCurr > 1e12 ? tCurr / 1000 : tCurr;
      const dt = sCurr - sPrev;
      if (dt >= 60 && dt <= 7 * 86_400) {
        deltasSec.push(dt);
      }
    }
  }
  deltasSec.sort((a, b) => a - b);
  const medianSec =
    deltasSec.length > 0 ? deltasSec[Math.floor(deltasSec.length / 2)] : 86_400;
  const barsPerDay =
    Math.abs(medianSec - 86_400) <= 3_600
      ? 1
      : clamp(86_400 / medianSec, 1 / 7, 24);

  const logReturns: number[] = [];
  const pctReturns: number[] = [];
  let peak = closes[0];
  let maxDd = 0;

  for (let i = 0; i < closes.length; i += 1) {
    const c = closes[i];
    if (c > peak) peak = c;
    const dd = ((c - peak) / peak) * 100;
    if (dd < maxDd) maxDd = dd;

    if (i > 0) {
      logReturns.push(Math.log(c / closes[i - 1]));
      pctReturns.push(((c - closes[i - 1]) / closes[i - 1]) * 100);
    }
  }

  const mean = logReturns.reduce((a, b) => a + b, 0) / logReturns.length;
  const variance =
    logReturns.reduce((acc, r) => acc + (r - mean) ** 2, 0) /
    Math.max(logReturns.length - 1, 1);
  const sigmaPerBar = Math.sqrt(Math.max(variance, 1e-8));
  const sigmaDaily = sigmaPerBar * Math.sqrt(barsPerDay);
  const sigmaDailyPct = Number((sigmaDaily * 100).toFixed(2));
  const sigmaAnnualPct = Number((sigmaDaily * Math.sqrt(365) * 100).toFixed(1));
  const band30dPct = Number((sigmaDaily * Math.sqrt(30) * 100).toFixed(1));

  const sortedPct = [...pctReturns].sort((a, b) => a - b);
  const idx5 = Math.max(0, Math.floor(0.05 * sortedPct.length));
  const var95Pct = Number((sortedPct[idx5] ?? -5).toFixed(2));
  const periodReturnPct = Number(
    (((closes[closes.length - 1] - closes[0]) / closes[0]) * 100).toFixed(2)
  );

  const recentWindowBars = Math.max(1, Math.round(30 * barsPerDay));
  const recent30 = closes.slice(-recentWindowBars);
  const high30d = recent30.length > 0 ? Math.max(...recent30) : effectiveSpot * 1.2;
  const low30d = recent30.length > 0 ? Math.min(...recent30) : effectiveSpot * 0.8;
  const suggestedRangeMinPct = -Math.round(clamp(band30dPct * 0.85, 6, 45));
  const suggestedRangeMaxPct = Math.round(clamp(band30dPct * 1.12, 8, 70));

  return {
    poolAddress,
    candleCount: closes.length,
    source: isSyntheticSource ? "fallback" : source,
    isSyntheticFallback: isSyntheticSource,
    spotPrice: effectiveSpot,
    sigmaDailyPct,
    sigmaAnnualPct,
    band30dPct,
    var95Pct,
    maxDrawdown90dPct: Number(maxDd.toFixed(2)),
    periodReturnPct,
    high30d,
    low30d,
    suggestedRangeMinPct,
    suggestedRangeMaxPct,
  };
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

  private finishStep(step: AgentToolStep, summary: string): void {
    step.status = "done";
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
      const solBase = top.pools.filter((p) => isTrustedPoolForBaseSymbol(p, "SOL"));
      const solUsd = solBase.filter((p) =>
        USD_STABLE_QUOTE_SYMBOLS.has(p.quoteSymbol.toUpperCase())
      );
      const ranked = (solUsd.length > 0 ? solUsd : solBase)
        .slice()
        .sort(
          (a, b) =>
            b.reserveUsd * 0.6 + b.volume24hUsd * 0.4 - (a.reserveUsd * 0.6 + a.volume24hUsd * 0.4)
        );
      pools = ranked;
    } else if (cleanQuery.length >= 2) {
      const res = await fetchSolanaPools(cleanQuery, preset);
      source = res.source;
      const upper = cleanQuery.toUpperCase();
      const trustedExact = res.pools.filter((p) => isTrustedPoolForBaseSymbol(p, upper));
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
          b.reserveUsd * 0.45 + b.volume24hUsd * 0.55 - (a.reserveUsd * 0.45 + a.volume24hUsd * 0.55)
        );
      };
      trustedExact.sort(rankPool);
      otherExact.sort(rankPool);
      pools = [...trustedExact, ...partial, ...otherExact];
    } else {
      const res = await fetchSolanaPools("", preset);
      source = res.source;
      pools = res.pools;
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
        const preferredPrimary =
          (cleanQuery.length >= 2 ? selectBestPoolForSymbol(pools, cleanQuery) : null) ??
          pools.find((p) => !isCrossAssetGoldOrRwaQuotedPool(p)) ??
          null;
        if (preferredPrimary) {
          this.evidence.primaryPool = preferredPrimary;
        }
      }
    }

    const topPool = pools[0];
    const summary = topPool
      ? `${topPool.baseSymbol}/${topPool.quoteSymbol} (${topPool.dexName}) · TVL ${formatUsdCompact(topPool.reserveUsd)} · Vol ${formatUsdCompact(topPool.volume24hUsd)}`
      : `No direct Solana pool found for "${cleanQuery || preset}"`;
    this.finishStep(step, summary);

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
        volume24hUsd: Math.round(p.volume24hUsd),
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
        ? `Solana RPC + CoinGecko: Kiểm tra bytecode ${symbol}, Token-2022 & ví cá voi`
        : `Solana RPC + CoinGecko X-Ray: Auditing ${symbol} bytecode, Token-2022 & whale tape`
    );

    const [coingecko, onChain] = await Promise.all([
      fetchTokenSafetyAndTrades(args.mint, args.poolAddress, symbol),
      fetchSolanaMintOnChainIntel(args.mint),
    ]);

    const matchingJupQuote =
      this.evidence.jupiterByMint?.[args.mint]?.quote ??
      (this.evidence.jupiter?.quote.outputMint === args.mint
        ? this.evidence.jupiter.quote
        : null);
    const matchingJupUnroutable =
      matchingJupQuote !== null &&
      matchingJupQuote.source === "amm-fallback" &&
      Number(matchingJupQuote.outAmount ?? "0") <= 0;
    const matchingJupImpact =
      matchingJupQuote !== null && !matchingJupUnroutable
        ? Number.isFinite(matchingJupQuote.jupiterPriceImpactPct)
          ? matchingJupQuote.jupiterPriceImpactPct
          : matchingJupQuote.priceImpactPct
        : null;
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
      matchedPool && (matchedPool.buys24h > 0 || matchedPool.sells24h > 0)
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
      volume24hUsd: matchedPool && matchedPool.volume24hUsd > 0 ? matchedPool.volume24hUsd : null,
      txns24h: poolTxns24h,
      jupiterImpactPct: matchingJupImpact,
      noSellLiquidity: matchingJupUnroutable,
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
    const amountUsd = Math.max(50, Math.round(args.amountUsd || 5000));
    const poolReserveUsd = Math.max(
      1000,
      args.poolReserveUsd || jupPool?.reserveUsd || this.evidence.primaryPool?.reserveUsd || 250_000
    );
    const feeBps = args.feeBps ?? jupPool?.feeTierBps ?? this.evidence.primaryPool?.feeTierBps ?? 25;

    const step = this.startStep(
      "check_jupiter_execution",
      this.isVi
        ? `Báo giá Jupiter: Mô phỏng lệnh ${formatUsdCompact(amountUsd)} & trượt giá AMM`
        : `Jupiter Live Quote: Simulating ${formatUsdCompact(amountUsd)} swap & AMM slippage`
    );

    const bundle = await fetchJupiterLiveQuote({
      outputMint: args.outputMint,
      amountUsd,
      poolReserveUsd,
      feeBps,
    });

    const jupImpact = Number.isFinite(bundle.quote.jupiterPriceImpactPct)
      ? bundle.quote.jupiterPriceImpactPct
      : bundle.quote.priceImpactPct;
    const singleImpact = bundle.quote.singlePoolImpactPct;
    const recommendedSplits =
      jupImpact >= 1.0
        ? clamp(Math.ceil(jupImpact / 0.45), 2, 10)
        : jupImpact >= 0.5 && singleImpact >= 1.2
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
      jupPool && (jupPool.buys24h > 0 || jupPool.sells24h > 0)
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
      volume24hUsd: jupPool && jupPool.volume24hUsd > 0 ? jupPool.volume24hUsd : null,
      txns24h: jupPoolTxns24h,
      jupiterImpactPct:
        bundle.quote.source === "amm-fallback" &&
        Number(bundle.quote.outAmount ?? "0") <= 0
          ? null
          : jupImpact,
      noSellLiquidity:
        bundle.quote.source === "amm-fallback" &&
        Number(bundle.quote.outAmount ?? "0") <= 0,
      isHoneypot: matchedRisk?.coingecko.isHoneypot ?? null,
      tradeAmountUsd: amountUsd,
    });

    this.finishStep(
      step,
      `Jupiter ${jupImpact.toFixed(2)}% vs Single-Pool ${singleImpact.toFixed(2)}% (${bundle.quote.verdict}${recommendedSplits > 1 ? ` · Split ${recommendedSplits}x` : ""})`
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

  async analyzeOhlcvVolatility90d(args: {
    poolAddress: string;
    spotPrice?: number;
    capitalUsd?: number;
  }): Promise<Record<string, unknown>> {
    const spot =
      args.spotPrice && args.spotPrice > 0
        ? args.spotPrice
        : this.evidence.primaryPool?.priceUsd || 100;

    const cgLabel = this.cgProviderLabel();
    const step = this.startStep(
      "analyze_ohlcv_volatility_90d",
      this.isVi
        ? `${cgLabel} OHLCV: Tính biến động 90 ngày, VaR95 & biên khung CLMM`
        : `${cgLabel} OHLCV: Computing 90d volatility, VaR95 & calibrated CLMM range`
    );

    const { candles, source } = await fetchPoolOhlcv90d(args.poolAddress, spot);
    const analysis = computeVolatilityFromCandles(args.poolAddress, spot, candles, source);
    const effectiveSource = analysis.isSyntheticFallback ? "fallback" : source;

    this.evidence.volatility = analysis;
    this.evidence.ohlcvCandles = candles.map((c) => ({
      t: c.timestamp,
      d: c.dateLabel,
      c: c.close,
      h: c.high,
      l: c.low,
    }));
    this.evidence.ohlcvSource = effectiveSource;

    this.finishStep(
      step,
      analysis.isSyntheticFallback
        ? this.isVi
          ? `Dữ liệu dự phòng (${analysis.candleCount} nến) · σ ước tính ${analysis.sigmaAnnualPct}%/năm`
          : `Fallback series (${analysis.candleCount} bars) · est. σ ${analysis.sigmaAnnualPct}%/yr`
        : `${analysis.candleCount}d OHLCV · σ ${analysis.sigmaAnnualPct}%/yr · VaR95 ${analysis.var95Pct}% · Range [${analysis.suggestedRangeMinPct}%, +${analysis.suggestedRangeMaxPct}%]`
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
    const capitalUsd = Math.max(250, Math.round(args.capitalUsd ?? 3_000));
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
    const cleanTop = topRes.pools.filter(
      (p) =>
        !(p.suspiciousFlags && p.suspiciousFlags.length > 0) &&
        p.reserveUsd >= 350_000 &&
        p.healthScore >= 60,
    );
    const cleanRwa = rwaRes.pools.filter(
      (p) =>
        !(p.suspiciousFlags && p.suspiciousFlags.length > 0) &&
        p.reserveUsd >= 150_000,
    );
    const filteredOutCount = Math.max(
      0,
      allRaw.length - (cleanTop.length + cleanRwa.length),
    );

    cachePools([...cleanTop, ...cleanRwa]);

    const solPool =
      cleanTop.find(
        (p) =>
          p.baseSymbol.toUpperCase() === "SOL" &&
          ["USDC", "USDT", "PYUSD"].includes(p.quoteSymbol.toUpperCase()),
      ) ??
      cleanTop[0] ??
      topRes.pools[0] ??
      cleanRwa[0] ??
      rwaRes.pools[0] ??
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
      cleanRwa.find((p) => p.baseSymbol.toUpperCase() === "PAXG") ?? null;
    const equityPool =
      cleanRwa.find((p) => p.baseSymbol.toUpperCase() === "NVDAX") ?? null;

    const [solOhlcv, secOhlcv, goldOhlcv, jupBundle] = await Promise.all([
      fetchPoolOhlcv90d(solPool.address, solPool.priceUsd),
      secondaryPool
        ? fetchPoolOhlcv90d(secondaryPool.address, secondaryPool.priceUsd)
        : Promise.resolve({ candles: [], source: "fallback" as const }),
      goldPool
        ? fetchPoolOhlcv90d(goldPool.address, goldPool.priceUsd)
        : Promise.resolve({ candles: [], source: "fallback" as const }),
      fetchJupiterLiveQuote({
        outputMint: solPool.baseMint,
        amountUsd: capitalUsd,
        poolReserveUsd: solPool.reserveUsd,
        feeBps: solPool.feeTierBps,
      }),
    ]);

    const buildCandidate = (
      pool: SolanaPool,
      category: MultiPoolScanCandidate["category"],
      candles: Array<{ close: number; timestamp?: number }>,
      source: string,
    ): MultiPoolScanCandidate => {
      const vol = computeVolatilityFromCandles(
        pool.address,
        pool.priceUsd,
        candles,
        source,
      );
      const baseApr = Math.max(12, Math.min(pool.estimatedBaseApr || 45, 450));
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
        sigmaAnnualPct: vol.sigmaAnnualPct,
        maxDrawdown90dPct: vol.maxDrawdown90dPct,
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
      primaryCrypto,
      secondaryCrypto,
      goldRwa,
      equityRwa,
      scannedCount: allRaw.length,
      filteredOutCount,
      jupiterSlippagePct: Number(
        (jupBundle.quote.jupiterPriceImpactPct ?? 0).toFixed(3),
      ),
      solCandles90d,
      goldCandles90d,
      ohlcvSource: solOhlcv.source,
    };

    this.evidence.primaryPool = solPool;
    this.evidence.pools = cleanTop.length > 0 ? cleanTop : topRes.pools;
    this.evidence.volatility = computeVolatilityFromCandles(
      solPool.address,
      solPool.priceUsd,
      solOhlcv.candles,
      solOhlcv.source,
    );
    this.evidence.ohlcvCandles = solCandles90d;
    this.evidence.ohlcvSource = solOhlcv.source;
    this.evidence.goldOhlcvCandles = goldCandles90d;
    this.evidence.jupiter = { ...jupBundle, recommendedSplits: 1 };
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
      `Scanned ${allRaw.length} pools (filtered ${filteredOutCount} risky) → ${scannedLabels} · 90d σ=${primaryCrypto.sigmaAnnualPct}% · Jupiter ${scan.jupiterSlippagePct}%`,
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
      baseAprPct: args.baseAprPct ?? this.evidence.primaryPool?.estimatedBaseApr,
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
        "Fetch real 90-day daily OHLCV candles from CoinGecko Pro and compute annualized volatility sigma, 30d expected band, empirical daily VaR95, max drawdown, and volatility-calibrated CLMM [rangeMinPct, rangeMaxPct].",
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
          riskySharePct: report.riskySharePct,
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
