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
} from "@/lib/solana-onchain";
import type { PoolPreset, SolanaPool } from "@/lib/types";
import type { AgentToolStep } from "@/whiteboard/types";
import {
  parseAndNormalizeGenUiAppSpec,
  type GenUiAppSpec,
} from "@/lib/genui-engine";
import {
  computeQuantMath,
  type QuantMathInput,
  type QuantMathMode,
} from "@/lib/harness/quant-calculator";
import { verifyGenUiSpecMath } from "@/lib/harness/math-verifier";
import { recordSessionCalculation } from "@/lib/harness/session-store";
import { clamp, isRwaTokenSymbol } from "./intent";
import type {
  GatheredEvidence,
  OpenAiToolCall,
  VolatilityAnalysis,
} from "./types";

// Module-level pool metadata cache so follow-up turns immediately resolve activePoolAddress
export const poolMetadataCache = new Map<string, SolanaPool>();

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

export function computeVolatilityFromCandles(
  poolAddress: string,
  spotPrice: number,
  candles: Array<{ close: number }>,
  source: string
): VolatilityAnalysis {
  const closes = candles.map((c) => c.close).filter((v) => Number.isFinite(v) && v > 0);
  const effectiveSpot = closes[closes.length - 1] ?? (spotPrice > 0 ? spotPrice : 1);

  if (closes.length < 3) {
    return {
      poolAddress,
      candleCount: closes.length,
      source,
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
  const sigmaDaily = Math.sqrt(Math.max(variance, 1e-8));
  const sigmaDailyPct = Number((sigmaDaily * 100).toFixed(2));
  const sigmaAnnualPct = Number((sigmaDaily * Math.sqrt(365) * 100).toFixed(1));
  const band30dPct = Number((sigmaDaily * Math.sqrt(30) * 100).toFixed(1));

  const sortedPct = [...pctReturns].sort((a, b) => a - b);
  const idx5 = Math.max(0, Math.floor(0.05 * sortedPct.length));
  const var95Pct = Number((sortedPct[idx5] ?? -5).toFixed(2));
  const periodReturnPct = Number(
    (((closes[closes.length - 1] - closes[0]) / closes[0]) * 100).toFixed(2)
  );

  const recent30 = closes.slice(-30);
  const high30d = recent30.length > 0 ? Math.max(...recent30) : effectiveSpot * 1.2;
  const low30d = recent30.length > 0 ? Math.min(...recent30) : effectiveSpot * 0.8;
  const suggestedRangeMinPct = -Math.round(clamp(band30dPct * 0.85, 6, 45));
  const suggestedRangeMaxPct = Math.round(clamp(band30dPct * 1.12, 8, 70));

  return {
    poolAddress,
    candleCount: closes.length,
    source,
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
    risk: null,
    jupiter: null,
    volatility: null,
  };
  private stepSeq = 0;
  private onTrace?: (step: AgentToolStep) => void;
  public readonly sessionId?: string;

  constructor(onTrace?: (step: AgentToolStep) => void, sessionId?: string) {
    this.onTrace = onTrace;
    this.sessionId = sessionId;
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

    const step = this.startStep(
      "search_coingecko_pools",
      cleanQuery
        ? `CoinGecko Pro: Searching Solana pools for ${cleanQuery}`
        : `CoinGecko Pro: Scanning ${preset} Solana pools`
    );

    let pools: SolanaPool[] = [];
    let source = "coingecko-pro";

    if (/^w?sol$/i.test(cleanQuery)) {
      const top = await fetchSolanaPools("", "top-solana");
      source = top.source;
      const solBase = top.pools.filter((p) => p.baseSymbol.toUpperCase() === "SOL");
      const solUsd = solBase.filter((p) =>
        ["USDC", "USDT", "PYUSD"].includes(p.quoteSymbol.toUpperCase())
      );
      const ranked = (solUsd.length > 0 ? solUsd : solBase.length > 0 ? solBase : top.pools)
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
      const exactBase = res.pools.filter((p) => p.baseSymbol.toUpperCase() === upper);
      const partial = res.pools.filter((p) => p.baseSymbol.toUpperCase() !== upper);
      exactBase.sort(
        (a, b) =>
          b.reserveUsd * 0.45 + b.volume24hUsd * 0.55 - (a.reserveUsd * 0.45 + a.volume24hUsd * 0.55)
      );
      pools = [...exactBase, ...partial];
    } else {
      const res = await fetchSolanaPools("", preset);
      source = res.source;
      pools = res.pools;
    }

    cachePools(pools);
    if (pools.length > 0) {
      this.evidence.pools = pools;
      if (!this.evidence.primaryPool) {
        this.evidence.primaryPool = pools[0];
      }
    }

    const topPool = pools[0];
    const summary = topPool
      ? `${topPool.baseSymbol}/${topPool.quoteSymbol} (${topPool.dexName}) · TVL ${formatUsdCompact(topPool.reserveUsd)} · Vol ${formatUsdCompact(topPool.volume24hUsd)} · Health ${topPool.healthScore}/100`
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
    const symbol = (args.symbol || this.evidence.primaryPool?.baseSymbol || "TOKEN").trim();
    const step = this.startStep(
      "inspect_token_and_onchain_risk",
      `Solana RPC + CoinGecko X-Ray: Auditing ${symbol} bytecode, Token-2022 & whale tape`
    );

    const [coingecko, onChain] = await Promise.all([
      fetchTokenSafetyAndTrades(args.mint, args.poolAddress, symbol),
      fetchSolanaMintOnChainIntel(args.mint),
    ]);

    const unified = evaluateUnifiedSolanaRisk(onChain, coingecko, {
      jupiterImpactPct: this.evidence.jupiter?.quote.jupiterPriceImpactPct ?? null,
    });
    const effectiveTop10Pct = onChain.top10SupplyPct ?? coingecko.top10HolderPct ?? null;

    this.evidence.risk = {
      mint: args.mint,
      poolAddress: args.poolAddress,
      symbol: coingecko.symbol || symbol,
      coingecko,
      onChain,
      unified,
      effectiveTop10Pct,
    };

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

    const preTradeVerdict = evaluatePreTradeVerdict({
      baseMint: args.mint,
      mintAuthorityActive,
      freezeAuthorityActive,
      isToken2022: onChain.tokenProgram === "token-2022",
      hasPermanentDelegate: Boolean(onChain.permanentDelegate),
      transferFeeBps: onChain.transferFeeBps ?? 0,
      top10Pct: effectiveTop10Pct,
      tvlUsd: this.evidence.primaryPool?.reserveUsd ?? null,
      jupiterImpactPct: this.evidence.jupiter?.quote.jupiterPriceImpactPct ?? null,
      tradeAmountUsd: this.evidence.jupiter?.quote.amountUsd ?? 2_000,
    });

    const programTag =
      onChain.tokenProgram === "token-2022"
        ? "Token-2022"
        : onChain.tokenProgram === "spl-token"
          ? "SPL Token"
          : "Unknown Prog";
    const delegateTag = onChain.permanentDelegate ? " · PermanentDelegate ACTIVE" : "";
    const top10Tag = effectiveTop10Pct !== null ? ` · Top-10 ${effectiveTop10Pct.toFixed(1)}%` : "";
    const gtTag = coingecko.gtScore !== null ? ` · GT ${coingecko.gtScore.toFixed(0)}` : "";

    this.finishStep(
      step,
      `${programTag}${delegateTag}${top10Tag}${gtTag} · Risk ${preTradeVerdict.score}/100 (${preTradeVerdict.level.toUpperCase()})`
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
    const amountUsd = Math.max(50, Math.round(args.amountUsd || 5000));
    const poolReserveUsd = Math.max(
      1000,
      args.poolReserveUsd || this.evidence.primaryPool?.reserveUsd || 250_000
    );
    const feeBps = args.feeBps ?? this.evidence.primaryPool?.feeTierBps ?? 25;

    const step = this.startStep(
      "check_jupiter_execution",
      `Jupiter v1 Live Quote: Simulating ${formatUsdCompact(amountUsd)} swap & AMM slippage`
    );

    const bundle = await fetchJupiterLiveQuote({
      outputMint: args.outputMint,
      amountUsd,
      poolReserveUsd,
      feeBps,
    });

    const jupImpact = bundle.quote.jupiterPriceImpactPct;
    const singleImpact = bundle.quote.singlePoolImpactPct;
    const recommendedSplits =
      jupImpact >= 1.0
        ? clamp(Math.ceil(jupImpact / 0.45), 2, 10)
        : jupImpact >= 0.5 && singleImpact >= 1.2
          ? clamp(Math.ceil(jupImpact / 0.35), 2, 6)
          : 1;

    this.evidence.jupiter = { ...bundle, recommendedSplits };
    if (this.evidence.risk) {
      this.evidence.risk.unified = evaluateUnifiedSolanaRisk(
        this.evidence.risk.onChain,
        this.evidence.risk.coingecko,
        { jupiterImpactPct: jupImpact },
      );
    }

    const preTradeVerdict = evaluatePreTradeVerdict({
      baseMint: args.outputMint,
      mintAuthorityActive: this.evidence.risk?.onChain.ok
        ? Boolean(this.evidence.risk.onChain.mintAuthority)
        : null,
      freezeAuthorityActive: this.evidence.risk?.onChain.ok
        ? Boolean(this.evidence.risk.onChain.freezeAuthority)
        : null,
      isToken2022: this.evidence.risk?.onChain.tokenProgram === "token-2022",
      hasPermanentDelegate: Boolean(this.evidence.risk?.onChain.permanentDelegate),
      transferFeeBps: this.evidence.risk?.onChain.transferFeeBps ?? 0,
      top10Pct: this.evidence.risk?.effectiveTop10Pct ?? null,
      tvlUsd: poolReserveUsd,
      jupiterImpactPct: jupImpact,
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

    const step = this.startStep(
      "analyze_ohlcv_volatility_90d",
      "CoinGecko Pro OHLCV: Computing 90d volatility, VaR95 & calibrated CLMM range"
    );

    const { candles, source } = await fetchPoolOhlcv90d(args.poolAddress, spot);
    const analysis = computeVolatilityFromCandles(args.poolAddress, spot, candles, source);

    this.evidence.volatility = analysis;

    this.finishStep(
      step,
      `${analysis.candleCount}d OHLCV · σ ${analysis.sigmaAnnualPct}%/yr · VaR95 ${analysis.var95Pct}% · Range [${analysis.suggestedRangeMinPct}%, +${analysis.suggestedRangeMaxPct}%]`
    );

    return {
      ...analysis,
      capitalUsd: args.capitalUsd ?? 5000,
    };
  }

  runQuantMath(args: QuantMathInput): Record<string, unknown> {
    const step = this.startStep(
      "compute_quant_math",
      `Quant Math Engine: Computing exact ${args.mode} financial formulas`,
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
      "AST Math Verifier: Running 5-stage boundary & %-scale audit",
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

    const audit = verifyGenUiSpecMath(normalized, this.evidence.primaryPool, repaired);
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

export async function executeToolCall(
  runner: AgentToolRunner,
  tc: OpenAiToolCall
): Promise<Record<string, unknown>> {
  let args: Record<string, unknown> = {};
  try {
    args = JSON.parse(tc.function.arguments || "{}") as Record<string, unknown>;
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

      case "inspect_token_and_onchain_risk":
        return await runner.inspectTokenAndOnChainRisk({
          mint: String(args.mint || runner.evidence.primaryPool?.baseMint || ""),
          poolAddress: String(args.poolAddress || runner.evidence.primaryPool?.address || ""),
          symbol: typeof args.symbol === "string" ? args.symbol : undefined,
        });

      case "check_jupiter_execution":
        return await runner.checkJupiterExecution({
          outputMint: String(args.outputMint || runner.evidence.primaryPool?.baseMint || ""),
          amountUsd: Number(args.amountUsd || 5000),
          poolReserveUsd: Number(
            args.poolReserveUsd || runner.evidence.primaryPool?.reserveUsd || 250_000
          ),
          feeBps: args.feeBps !== undefined ? Number(args.feeBps) : undefined,
        });

      case "analyze_ohlcv_volatility_90d":
        return await runner.analyzeOhlcvVolatility90d({
          poolAddress: String(args.poolAddress || runner.evidence.primaryPool?.address || ""),
          spotPrice: Number(args.spotPrice || runner.evidence.primaryPool?.priceUsd || 100),
          capitalUsd: args.capitalUsd !== undefined ? Number(args.capitalUsd) : undefined,
        });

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
        const numOpt = (k: string): number | undefined =>
          typeof args[k] === "number" && Number.isFinite(args[k]) ? (args[k] as number) : undefined;
        return runner.runQuantMath({
          mode,
          capitalUsd: numOpt("capitalUsd"),
          spotPrice: numOpt("spotPrice"),
          horizonDays: numOpt("horizonDays"),
          rangeMinPct: numOpt("rangeMinPct"),
          rangeMaxPct: numOpt("rangeMaxPct"),
          baseAprPct: numOpt("baseAprPct"),
          collateralQty: numOpt("collateralQty"),
          collateralPriceUsd: numOpt("collateralPriceUsd"),
          debtUsd: numOpt("debtUsd"),
          liquidationThreshold: numOpt("liquidationThreshold"),
          borrowAprPct: numOpt("borrowAprPct"),
          yieldAprPct: numOpt("yieldAprPct"),
          monthlyWithdrawalUsd: numOpt("monthlyWithdrawalUsd"),
          monthlyContributionUsd: numOpt("monthlyContributionUsd"),
          months: numOpt("months"),
          savingsAprPct: numOpt("savingsAprPct"),
          spotWeightPct: numOpt("spotWeightPct"),
          tpPct: numOpt("tpPct"),
          slPct: numOpt("slPct"),
          lpAprPct: numOpt("lpAprPct"),
          rwaWeightPct: numOpt("rwaWeightPct"),
          goldWeightPct: numOpt("goldWeightPct"),
          usdcWeightPct: numOpt("usdcWeightPct"),
        });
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
