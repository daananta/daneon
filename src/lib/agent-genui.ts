import { z } from "zod";
import {
  fetchPoolOhlcv90d,
  fetchSolanaPools,
  fetchTokenSafetyAndTrades,
} from "@/lib/coingecko";
import { formatUsdCompact } from "@/lib/format";
import {
  buildDcaLadderFallbackSpec,
  buildGenUiMarketContext,
  buildLeverageLpCashflowFallbackSpec,
  evaluateGenUiApp,
  parseAndNormalizeGenUiAppSpec,
  type GenUiAppSpec,
  type GenUiMarketExtras,
} from "@/lib/genui-engine";
import {
  evaluateUnifiedSolanaRisk,
  fetchJupiterLiveQuote,
  fetchSolanaMintOnChainIntel,
  type JupiterLiveQuoteBundle,
  type SolanaMintOnChainIntel,
  type UnifiedSolanaRiskSummary,
} from "@/lib/solana-onchain";
import type {
  PoolPreset,
  SolanaPool,
  TokenSafetyIntel,
} from "@/lib/types";
import {
  DEFAULT_NODE_PARAMS,
  NODE_KIND_META,
  applyDagreLayout,
  createDefaultCustomCalcConfig,
  createUniqueNodeId,
  evaluateCustomCalc,
  normalizeNodeParams,
  sanitizeNodeId,
} from "@/whiteboard/layout";
import type {
  AgentToolStep,
  CustomCalcConfig,
  MultiCompareNodeConfig,
  WhaleCatalystNodeConfig,
  WhiteboardEdgeItem,
  WhiteboardGraphState,
  WhiteboardNodeItem,
  WhiteboardNodeKind,
  WhiteboardNodeParams,
} from "@/whiteboard/types";

export interface ConversationTurn {
  role: "user" | "assistant";
  content: string;
}

export interface AgentGenUiRequest {
  prompt: string;
  currentGraph: WhiteboardGraphState;
  activePoolAddress: string;
  conversationHistory?: ConversationTurn[];
  onTrace?: (step: AgentToolStep) => void;
}

export interface AgentGenUiResponse {
  action?: "replace" | "tail_chain" | "branch" | "mutate_params" | "update_genui";
  reply: string;
  toolTrace: AgentToolStep[];
  followUpPrompts: string[];
  newlyAddedNodeIds: string[];
  nextGraph: WhiteboardGraphState;
  suggestedPreset?: PoolPreset;
  filterQuery?: string;
  plannerSource: "llm" | "local";
}

interface VolatilityAnalysis {
  poolAddress: string;
  candleCount: number;
  source: string;
  spotPrice: number;
  sigmaDailyPct: number;
  sigmaAnnualPct: number;
  band30dPct: number;
  var95Pct: number;
  maxDrawdown90dPct: number;
  periodReturnPct: number;
  high30d: number;
  low30d: number;
  suggestedRangeMinPct: number;
  suggestedRangeMaxPct: number;
}

interface RiskInspectionResult {
  mint: string;
  poolAddress: string;
  symbol: string;
  coingecko: TokenSafetyIntel;
  onChain: SolanaMintOnChainIntel;
  unified: UnifiedSolanaRiskSummary;
  effectiveTop10Pct: number | null;
}

interface GatheredEvidence {
  pools: SolanaPool[];
  primaryPool: SolanaPool | null;
  risk: RiskInspectionResult | null;
  jupiter: (JupiterLiveQuoteBundle & { recommendedSplits: number }) | null;
  volatility: VolatilityAnalysis | null;
}

const NodeKindSchema = z.enum([
  "pool-root",
  "safety-xray",
  "jupiter-routing",
  "clmm-monte-carlo",
  "rwa-basket",
  "stress-hedge",
  "custom-calc",
  "genui-app",
  "whale-catalyst",
  "multi-compare",
]);

const MultiCompareNodeConfigSchema = z.object({
  symbols: z.array(z.string().min(1).max(16)).max(4).optional(),
  preset: z.enum(["ai-meme", "rwa", "top"]).optional(),
  title: z.string().max(100).optional(),
});

const WhaleCatalystNodeConfigSchema = z.object({
  symbol: z.string().max(16).optional(),
  poolAddress: z.string().max(80).optional(),
  mint: z.string().max(80).optional(),
});

const CustomCalcSliderSchema = z.object({
  key: z.enum(["varA", "varB", "varC"]),
  label: z.string().min(1).max(48),
  min: z.number(),
  max: z.number(),
  step: z.number().positive(),
  defaultValue: z.number(),
  unit: z.enum(["$", "%", "days", "x"]),
});

const CustomCalcConfigSchema = z.object({
  mode: z.enum(["goal-seek-lp", "bag-recovery", "rwa-weekend-arb"]),
  formulaNote: z.string().max(180).default("Live deterministic quant solver"),
  sliders: z.array(CustomCalcSliderSchema).min(1).max(3).optional(),
  values: z
    .object({
      varA: z.number().optional(),
      varB: z.number().optional(),
      varC: z.number().optional(),
    })
    .partial()
    .optional(),
});

const PartialParamsSchema = z
  .object({
    capitalUsd: z.number().optional(),
    rangeMinPct: z.number().optional(),
    rangeMaxPct: z.number().optional(),
    shockPct: z.number().optional(),
    hedgeShiftPct: z.number().optional(),
    goldWeightPct: z.number().optional(),
    usdcWeightPct: z.number().optional(),
    horizonDays: z.number().optional(),
  })
  .partial();

const DeclarativeNodeSpecSchema = z.object({
  kind: NodeKindSchema,
  title: z.string().min(2).max(100),
  branchLabel: z.string().max(48).optional(),
  edgeLabel: z.string().max(40).optional(),
  agentReasoning: z.string().max(200).optional(),
  poolAddress: z.string().optional(),
  params: PartialParamsSchema.optional(),
  customCalc: CustomCalcConfigSchema.optional(),
  genUiApp: z.unknown().optional(),
  genUiValues: z.record(z.number().finite()).optional(),
  compareConfig: MultiCompareNodeConfigSchema.optional(),
  whaleConfig: WhaleCatalystNodeConfigSchema.optional(),
});

const LlmActionPlanSchema = z.object({
  action: z.enum([
    "replace",
    "tail_chain",
    "branch",
    "mutate_params",
    "update_genui",
  ]),
  targetNodeId: z.string().max(64).optional(),
  reply: z.string().min(4).max(1400),
  suggestedPreset: z.enum(["top-solana", "rwa", "meme"]).optional(),
  filterQuery: z.string().max(32).optional(),
  followUpPrompts: z.array(z.string().min(4).max(200)).max(5).optional(),
  newNodes: z.array(DeclarativeNodeSpecSchema).max(6).default([]),
  paramUpdates: PartialParamsSchema.optional(),
});

type LlmActionPlan = z.infer<typeof LlmActionPlanSchema>;
type DeclarativeNodeSpec = z.infer<typeof DeclarativeNodeSpecSchema>;

// Module-level pool metadata cache so follow-up turns immediately resolve activePoolAddress
const poolMetadataCache = new Map<string, SolanaPool>();

function cachePools(pools: SolanaPool[]): void {
  for (const p of pools) {
    if (p.address) poolMetadataCache.set(p.address, p);
  }
}

async function resolvePoolByAddress(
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

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

function isVietnamesePrompt(prompt: string): boolean {
  return /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]|\b(thêm|so sánh|nhánh|vốn|sập|kiểm tra|trượt giá|rổ|vàng|phòng vệ|đổi|mua thẳng|đọ|phân tích|giúp|đồng|rải|lọt khung|nối thêm)\b/i.test(
    prompt
  );
}

interface ExtractedOverrides {
  capitalUsd?: number;
  shockPct?: number;
  rangeMinPct?: number;
  rangeMaxPct?: number;
  hedgeShiftPct?: number;
  goldWeightPct?: number;
  usdcWeightPct?: number;
  horizonDays?: number;
}

export function extractParamOverrides(prompt: string): ExtractedOverrides {
  const overrides: ExtractedOverrides = {};

  const capMatch = prompt.match(
    /\$\s*([\d,]+(?:\.\d+)?)\s*(k)?\b|(?:vốn|capital|size|lệnh|order|đem|có)\s*(?:lên|thành|là|=|:)?\s*\$?\s*([\d,]+(?:\.\d+)?)\s*(k)?\b|\b([\d,]+(?:\.\d+)?)\s*(k)?\s*(?:usd|usdc|dollars?)\b/i
  );
  if (capMatch) {
    const rawStr = (capMatch[1] || capMatch[3] || capMatch[5] || "").replace(/,/g, "");
    const hasK = Boolean(capMatch[2] || capMatch[4] || capMatch[6]);
    const parsed = Number(rawStr) * (hasK ? 1000 : 1);
    if (Number.isFinite(parsed) && parsed >= 50) {
      overrides.capitalUsd = Math.round(Math.min(parsed, 1_000_000));
    }
  }

  const rangeMatch = prompt.match(
    /(-\d{1,2})\s*%?\s*(?:đến|to|\/|~|-|–|,)\s*\+?(\d{1,3})\s*%/i
  );
  if (rangeMatch) {
    const minVal = Number(rangeMatch[1]);
    const maxVal = Number(rangeMatch[2]);
    if (Number.isFinite(minVal) && Number.isFinite(maxVal)) {
      overrides.rangeMinPct = clamp(minVal, -75, -1);
      overrides.rangeMaxPct = clamp(maxVal, 1, 150);
    }
  }

  const shockMatch = prompt.match(
    /(?:shock|crash|drop|drops|sập|giảm|cú sập|stress)\s*(?:by\s*|lên\s*|xuống\s*|mạnh\s*)?(-?\d{1,2})\s*%/i
  );
  if (shockMatch) {
    const raw = Number(shockMatch[1]);
    if (Number.isFinite(raw)) {
      const signed = raw > 0 ? -raw : raw;
      overrides.shockPct = clamp(signed, -60, 60);
    }
  } else if (!rangeMatch) {
    const standaloneNeg = prompt.match(/(-\d{1,2})\s*%/);
    if (standaloneNeg && /sập|crash|shock|drop|stress|giảm|drawdown/i.test(prompt)) {
      const val = Number(standaloneNeg[1]);
      if (Number.isFinite(val)) {
        overrides.shockPct = clamp(val, -60, 60);
      }
    }
  }

  const hedgeMatch = prompt.match(
    /(?:hedge|shield|phòng vệ|khiên)\s*(?:lên|thành|=|:)?\s*(\d{1,2})\s*%/i
  );
  if (hedgeMatch) {
    const val = Number(hedgeMatch[1]);
    if (Number.isFinite(val)) {
      overrides.hedgeShiftPct = Math.round(clamp(val, 0, 80));
    }
  }

  const goldMatch = prompt.match(
    /(?:gold|paxg|vàng)\s*(?:lên|thành|=|:)?\s*(\d{1,2})\s*%/i
  );
  if (goldMatch) {
    const val = Number(goldMatch[1]);
    if (Number.isFinite(val)) {
      overrides.goldWeightPct = Math.round(clamp(val, 0, 70));
    }
  }

  const usdcMatch = prompt.match(
    /(?:usdc|stable|tiền mặt)\s*(?:lên|thành|=|:)?\s*(\d{1,2})\s*%/i
  );
  if (usdcMatch) {
    const val = Number(usdcMatch[1]);
    if (Number.isFinite(val)) {
      overrides.usdcWeightPct = Math.round(clamp(val, 0, 70));
    }
  }

  const horizonMatch = prompt.match(/\b(\d{1,3})\s*(?:ngày|days?|d)\b/i);
  if (horizonMatch) {
    const val = Number(horizonMatch[1]);
    if (Number.isFinite(val) && val >= 7 && val <= 180) {
      overrides.horizonDays = Math.round(val);
    }
  }

  return overrides;
}

const KNOWN_STOPWORDS = new Set([
  "USD",
  "USDC",
  "USDT",
  "LP",
  "CLMM",
  "RWA",
  "DEX",
  "TVL",
  "APR",
  "APY",
  "IL",
  "VAR",
  "CVAR",
  "RPC",
  "SPL",
  "AI",
  "UI",
  "DAG",
  "ETF",
  "TWAP",
  "A2UI",
  "GT",
]);

/**
 * Extracts an explicit Solana token symbol mentioned in the prompt (e.g. SOL, FIGHT, NVDAx, PAXG, JUP, WIF).
 */
export function extractTargetTokenSymbol(prompt: string): string | null {
  // 1. Explicit RWA / popular Solana tickers (case-insensitive)
  const known = prompt.match(
    /\b(NVDAx|AAPLx|TSLAx|SPYx|PAXG|FIGHT|SOL|JUP|WIF|BONK|RAY|RENDER|PYTH|TRUMP|PENGU|FARTCOIN|JTO|ORCA|POPCAT|MEW|BOME|PNUT|KMNO|DRIFT|PYUSD)\b/i
  );
  if (known) {
    const sym = known[1];
    if (/^nvdax$/i.test(sym)) return "NVDAx";
    if (/^aaplx$/i.test(sym)) return "AAPLx";
    if (/^tslax$/i.test(sym)) return "TSLAx";
    if (/^spyx$/i.test(sym)) return "SPYx";
    return sym.toUpperCase();
  }

  // 2. Explicit "đồng <TICKER>" / "token <TICKER>" / "coin <TICKER>"
  const phraseMatch = prompt.match(
    /(?:đồng|token|coin|mã|cặp)\s+\$?([A-Za-z][A-Za-z0-9]{1,10})\b/i
  );
  if (phraseMatch) {
    const candidate = phraseMatch[1];
    if (!KNOWN_STOPWORDS.has(candidate.toUpperCase())) {
      return candidate;
    }
  }

  // 3. $TICKER syntax (not $20,000)
  const dollarTicker = prompt.match(/\$([A-Za-z][A-Za-z0-9]{1,10})\b/);
  if (dollarTicker && !KNOWN_STOPWORDS.has(dollarTicker[1].toUpperCase())) {
    return dollarTicker[1];
  }

  return null;
}

function isRwaTokenSymbol(symbol: string, categories: string[] = []): boolean {
  const upper = symbol.toUpperCase();
  if (
    ["NVDAX", "PAXG", "AAPLX", "TSLAX", "SPYX", "XAUT", "USDY", "ONDO"].includes(
      upper
    ) ||
    upper.endsWith("X") && ["NVDA", "AAPL", "TSLA", "SPY", "META", "MSFT", "GOOG", "COIN"].some((p) => upper === `${p}X`)
  ) {
    return true;
  }
  return categories.some((c) => /rwa|stock|tokenized|gold|equity/i.test(c));
}

function computeVolatilityFromCandles(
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

  // Calibrate CLMM Min/Max range to realized 30d 1-sigma volatility band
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

// ============================================================================
// SERVER-SIDE TOOL RUNNER (Shared by DeepSeek Flash ReAct loop & Local Fallback)
// ============================================================================

class AgentToolRunner {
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

  constructor(onTrace?: (step: AgentToolStep) => void) {
    this.onTrace = onTrace;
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
      const solBase = top.pools.filter(
        (p) => p.baseSymbol.toUpperCase() === "SOL"
      );
      const solUsd = solBase.filter((p) =>
        ["USDC", "USDT", "PYUSD"].includes(p.quoteSymbol.toUpperCase())
      );
      const ranked = (solUsd.length > 0 ? solUsd : solBase.length > 0 ? solBase : top.pools)
        .slice()
        .sort((a, b) => b.reserveUsd * 0.6 + b.volume24hUsd * 0.4 - (a.reserveUsd * 0.6 + a.volume24hUsd * 0.4));
      pools = ranked;
    } else if (cleanQuery.length >= 2) {
      const res = await fetchSolanaPools(cleanQuery, preset);
      source = res.source;
      const upper = cleanQuery.toUpperCase();
      const exactBase = res.pools.filter(
        (p) => p.baseSymbol.toUpperCase() === upper
      );
      const partial = res.pools.filter(
        (p) => p.baseSymbol.toUpperCase() !== upper
      );
      // Sort exact matches by a balance of TVL + 24h Volume so primary pool surfaces first
      exactBase.sort(
        (a, b) =>
          b.reserveUsd * 0.45 + b.volume24hUsd * 0.55 -
          (a.reserveUsd * 0.45 + a.volume24hUsd * 0.55)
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

    const unified = evaluateUnifiedSolanaRisk(onChain, coingecko);
    const effectiveTop10Pct =
      onChain.top10SupplyPct ?? coingecko.top10HolderPct ?? null;

    this.evidence.risk = {
      mint: args.mint,
      poolAddress: args.poolAddress,
      symbol: coingecko.symbol || symbol,
      coingecko,
      onChain,
      unified,
      effectiveTop10Pct,
    };

    const programTag =
      onChain.tokenProgram === "token-2022"
        ? "Token-2022"
        : onChain.tokenProgram === "spl-token"
          ? "SPL Token"
          : "Unknown Prog";
    const delegateTag = onChain.permanentDelegate
      ? " · PermanentDelegate ACTIVE"
      : "";
    const top10Tag =
      effectiveTop10Pct !== null
        ? ` · Top-10 ${effectiveTop10Pct.toFixed(1)}%`
        : "";
    const gtTag =
      coingecko.gtScore !== null ? ` · GT ${coingecko.gtScore.toFixed(0)}` : "";

    this.finishStep(
      step,
      `${programTag}${delegateTag}${top10Tag}${gtTag} · Risk ${unified.riskScore}/100 (${unified.verdict})`
    );

    return {
      symbol: coingecko.symbol || symbol,
      mint: args.mint,
      tokenProgram: onChain.tokenProgram,
      permanentDelegateActive: Boolean(onChain.permanentDelegate),
      transferFeeBps: onChain.transferFeeBps,
      transferHookActive: Boolean(onChain.transferHook),
      mintAuthorityActive: Boolean(onChain.mintAuthority ?? coingecko.mintAuthority),
      freezeAuthorityActive: Boolean(onChain.freezeAuthority ?? coingecko.freezeAuthority),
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
    const analysis = computeVolatilityFromCandles(
      args.poolAddress,
      spot,
      candles,
      source
    );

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
}

// ============================================================================
// OPENAI-COMPATIBLE TOOL DECLARATIONS FOR DEEPSEEK FLASH
// ============================================================================

const AGENT_TOOLS = [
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
];

// ============================================================================
// GRAPH MATERIALIZATION, TAIL-CHAINING & DATA-DRIVEN FOLLOW-UPS
// ============================================================================

function buildDynamicFollowUpPrompts(
  graph: WhiteboardGraphState,
  symbol: string,
  capitalUsd: number,
  isVi: boolean
): string[] {
  const existingKinds = new Set(graph.nodes.map((n) => n.kind));
  const capText = `$${capitalUsd.toLocaleString("en-US")}`;
  const suggestions: string[] = [];

  if (existingKinds.has("genui-app")) {
    suggestions.push(
      isVi
        ? `Thêm thanh trượt trừ phí trượt giá 1.2% và cột so sánh với giữ nguyên USDC vào Micro-App`
        : `Add a 1.2% slippage slider and a Hold-USDC comparison column to the Micro-App`
    );
  }
  if (!existingKinds.has("clmm-monte-carlo")) {
    suggestions.push(
      isVi
        ? `Thế nếu đem ${capText} đi rải LP cho ${symbol} thì xác suất lọt khung 30 ngày thế nào?`
        : `What if I deploy ${capText} into a 30d ${symbol} CLMM LP range?`
    );
  }
  if (!existingKinds.has("stress-hedge")) {
    suggestions.push(
      isVi
        ? `Nếu tuần tới SOL sập 25% thì vị thế ${symbol} lỗ bao nhiêu và phòng vệ sao?`
        : `If SOL crashes 25% next week, how much does ${symbol} lose and how do I hedge?`
    );
  }
  if (!existingKinds.has("jupiter-routing")) {
    suggestions.push(
      isVi
        ? `Nối thêm bảng kiểm tra đường đi và trượt giá Jupiter cho lệnh ${capText}`
        : `Append Jupiter multi-hop routing & slippage audit for ${capText}`
    );
  }
  if (!existingKinds.has("rwa-basket")) {
    suggestions.push(
      isVi
        ? `Phối rổ phòng thủ ${symbol} + 30% Vàng PAXG + 20% USDC backtest 90 ngày`
        : `Backtest a 90d ${symbol} + 30% PAXG Gold + 20% USDC basket`
    );
  }
  if (!existingKinds.has("safety-xray")) {
    suggestions.push(
      isVi
        ? `Nối thêm bảng X-Ray kiểm tra Token-2022 và cá mập của ${symbol}`
        : `Append Token-2022 bytecode & whale tape Safety X-Ray for ${symbol}`
    );
  }
  if (suggestions.length < 3) {
    suggestions.push(
      isVi
        ? `Tách 2 nhánh What-If so sánh Tight LP vs Wide LP cho ${capText}`
        : `Fork 2 What-If branches comparing Tight LP vs Wide LP on ${capText}`
    );
  }

  return suggestions.slice(0, 3);
}

function getTailLeafNode(
  graph: WhiteboardGraphState,
  preferredPoolAddress?: string
): WhiteboardNodeItem | null {
  if (graph.nodes.length === 0) return null;
  const sources = new Set(graph.edges.map((e) => e.source));
  const leaves = graph.nodes.filter((n) => !sources.has(n.id));
  if (preferredPoolAddress) {
    const matchingLeaf = leaves
      .slice()
      .reverse()
      .find((n) => n.poolAddress === preferredPoolAddress);
    if (matchingLeaf) return matchingLeaf;
  }
  return leaves[leaves.length - 1] ?? graph.nodes[graph.nodes.length - 1];
}

function detectCustomCalcFromPrompt(
  prompt: string,
  pool: SolanaPool | null
): CustomCalcConfig | null {
  const lower = prompt.toLowerCase();

  // 1. Inverted Goal-Seek LP ("kiếm $400/tháng ... rủi ro văng khung dưới 20%, cần bao nhiêu vốn")
  if (
    /cần\s*(?:tối thiểu\s*)?bao nhiêu vốn|kiếm\s*\$?\s*[\d,]+.*(?:tháng|month|mo)|target\s+monthly|goal[\s-]?seek|mục tiêu.*(?:tháng|phí)|tiền phí.*tháng|rủi ro văng khung|minimum.*capital/i.test(
      lower
    )
  ) {
    const feeMatch = prompt.match(
      /\$\s*([\d,]+(?:\.\d+)?)\s*(?:\/tháng|\/mo|mỗi tháng|per month|monthly)?|([\d,]+)\s*(?:usd|usdc)\s*(?:\/tháng|mỗi tháng)/i
    );
    const targetFee = feeMatch
      ? Math.max(50, Math.min(20000, Number((feeMatch[1] || feeMatch[2]).replace(/,/g, "")) || 400))
      : 400;
    const riskMatch = prompt.match(
      /(?:dưới|under|<=|<|max|tối đa|văng khung[^\d]{0,12}|risk[^\d]{0,12})\s*(\d{1,2})\s*%/i
    );
    const maxRisk = riskMatch
      ? clamp(Number(riskMatch[1]) || 20, 5, 60)
      : 20;
    return createDefaultCustomCalcConfig("goal-seek-lp", pool, {
      varA: targetFee,
      varB: maxRisk,
    });
  }

  // 2. Underwater Bag Recovery ("đu đỉnh / kẹp hàng / gỡ lỗ / về bờ")
  if (
    /đu đỉnh|kẹp hàng|gỡ lỗ|về bờ|bag recovery|underwater|stuck|gồng lỗ|trung bình giá/i.test(
      lower
    )
  ) {
    const priceMatch = prompt.match(/(?:giá|entry|mua ở|at)\s*\$?\s*([\d,]+(?:\.\d+)?)/i);
    const entryOverride = priceMatch
      ? Number(priceMatch[1].replace(/,/g, ""))
      : undefined;
    const sizeMatch = prompt.match(/\$\s*([\d,]+(?:\.\d+)?)\s*(k)?\b/i);
    const stuckOverride = sizeMatch
      ? Number(sizeMatch[1].replace(/,/g, "")) * (sizeMatch[2] ? 1000 : 1)
      : undefined;
    return createDefaultCustomCalcConfig("bag-recovery", pool, {
      ...(entryOverride && Number.isFinite(entryOverride) ? { varA: entryOverride } : {}),
      ...(stuckOverride && Number.isFinite(stuckOverride) && stuckOverride >= 100
        ? { varB: stuckOverride }
        : {}),
    });
  }

  // 3. RWA Reference Spread ("lệch giá / depeg / chênh lệch Nasdaq / TradFi / arbitrage")
  if (
    /lệch giá|depeg|chênh lệch\s*(?:nasdaq|tradfi|giá)|tradfi|\barbitrage\b|\barb\b|premium|discount|cuối tuần/i.test(
      lower
    )
  ) {
    const refMatch = prompt.match(/(?:nasdaq|tradfi|close|đóng cửa|ref)\s*(?:ở|at|=|:)?\s*\$?\s*([\d,]+(?:\.\d+)?)/i);
    const refOverride = refMatch ? Number(refMatch[1].replace(/,/g, "")) : undefined;
    const sizeMatch = prompt.match(/(?:size|lệnh|vốn|trade)\s*\$?\s*([\d,]+(?:\.\d+)?)\s*(k)?\b/i);
    const sizeOverride = sizeMatch
      ? Number(sizeMatch[1].replace(/,/g, "")) * (sizeMatch[2] ? 1000 : 1)
      : undefined;
    return createDefaultCustomCalcConfig("rwa-weekend-arb", pool, {
      ...(refOverride && Number.isFinite(refOverride) ? { varA: refOverride } : {}),
      ...(sizeOverride && Number.isFinite(sizeOverride) ? { varB: sizeOverride } : {}),
    });
  }

  return null;
}

function resolveNodeCustomCalc(
  spec: DeclarativeNodeSpec,
  prompt: string,
  pool: SolanaPool | null
): CustomCalcConfig | undefined {
  if (spec.kind !== "custom-calc") return undefined;
  const fromPrompt = detectCustomCalcFromPrompt(prompt, pool);
  if (spec.customCalc) {
    const defaults = createDefaultCustomCalcConfig(
      spec.customCalc.mode,
      pool,
      spec.customCalc.values
    );
    return {
      mode: spec.customCalc.mode,
      formulaNote: spec.customCalc.formulaNote || defaults.formulaNote,
      sliders:
        spec.customCalc.sliders && spec.customCalc.sliders.length > 0
          ? spec.customCalc.sliders
          : defaults.sliders,
      values: {
        ...(defaults.values ?? {}),
        ...(spec.customCalc.values ?? {}),
      },
    };
  }
  return fromPrompt ?? createDefaultCustomCalcConfig("goal-seek-lp", pool);
}

function extractDefaultGenUiValues(spec: GenUiAppSpec): Record<string, number> {
  const values: Record<string, number> = {};
  for (const inp of spec.inputs) {
    values[inp.key] = inp.defaultValue;
  }
  return values;
}

function mergeCompatibleGenUiValues(
  newSpec: GenUiAppSpec,
  previousValues?: Record<string, number>,
  previousSpec?: GenUiAppSpec
): Record<string, number> {
  const merged = extractDefaultGenUiValues(newSpec);
  if (!previousValues) return merged;
  const oldDefaults = new Map<string, number>();
  for (const inp of previousSpec?.inputs ?? []) {
    oldDefaults.set(inp.key, inp.defaultValue);
  }

  for (const inp of newSpec.inputs) {
    const prev = previousValues[inp.key];
    if (prev === undefined || !Number.isFinite(prev)) continue;
    const oldDefault = oldDefaults.get(inp.key);
    // If the user hadn't moved this slider from the old default and AI updated the default, adopt the new default.
    if (
      oldDefault !== undefined &&
      prev === oldDefault &&
      inp.defaultValue !== oldDefault
    ) {
      merged[inp.key] = inp.defaultValue;
      continue;
    }
    merged[inp.key] =
      inp.kind === "toggle" ? (prev ? 1 : 0) : clamp(prev, inp.min, inp.max);
  }
  return merged;
}

function buildEvidenceMarketContext(
  evidence: GatheredEvidence,
  fallbackPool?: SolanaPool | null
): Record<string, number> {
  const pool = evidence.primaryPool ?? fallbackPool ?? null;
  const vol = evidence.volatility;
  const extras: GenUiMarketExtras | undefined = vol
    ? {
        sigmaAnnual: vol.sigmaAnnualPct / 100,
        high30d: vol.high30d,
        low30d: vol.low30d,
      }
    : undefined;
  return buildGenUiMarketContext(pool, extras);
}

interface BespokeGenUiFallbackMatch {
  spec: GenUiAppSpec;
  title: string;
  edgeLabel: string;
}

function buildWalletPortfolioStressSpec(
  pool: SolanaPool | null,
  initialPortfolioUsd: number
): GenUiAppSpec {
  const sym = pool?.baseSymbol ?? "SOL";
  const maxUsd = Math.max(250_000, Math.round(initialPortfolioUsd * 2.5));
  const stepUsd = initialPortfolioUsd >= 100_000 ? 5_000 : 500;
  return {
    version: "1.0",
    badge: "Wallet Portfolio Stress",
    subtitle: `Live Solana wallet ${sym} drawdown stress-test, LP fee carry & USDC/PAXG hedge allocator`,
    inputs: [
      {
        key: "portfolioUsd",
        label: "Wallet Value",
        kind: "slider",
        min: 500,
        max: maxUsd,
        step: stepUsd,
        defaultValue: clamp(Math.round(initialPortfolioUsd), 500, maxUsd),
        unit: "$",
      },
      {
        key: "lpAllocPct",
        label: "CLMM LP Allocation",
        kind: "slider",
        min: 0,
        max: 80,
        step: 5,
        defaultValue: 35,
        unit: "%",
      },
      {
        key: "hedgeAllocPct",
        label: "USDC + PAXG Shield",
        kind: "slider",
        min: 0,
        max: 70,
        step: 5,
        defaultValue: 25,
        unit: "%",
      },
      {
        key: "solShockPct",
        label: "SOL Shock Scenario",
        kind: "slider",
        min: -50,
        max: 80,
        step: 5,
        defaultValue: -25,
        unit: "%",
      },
      {
        key: "horizonDays",
        label: "Horizon",
        kind: "slider",
        min: 14,
        max: 180,
        step: 7,
        defaultValue: 90,
        unit: "d",
      },
    ],
    computed: [
      { key: "shockRatio", formula: "max(1 + solShockPct / 100, 0.05)" },
      { key: "simPrice", formula: "spotPrice * shockRatio" },
      {
        key: "spotWeightPct",
        formula: "max(100 - lpAllocPct - hedgeAllocPct, 0)",
      },
      {
        key: "unhedgedValueUsd",
        formula: "portfolioUsd * shockRatio",
      },
      {
        key: "lpFeesUsd",
        formula:
          "portfolioUsd * (lpAllocPct / 100) * (max(baseApr, 18) * 1.8 / 100) * (horizonDays / 365) * if(abs(solShockPct) > 35, 0.45, 1)",
      },
      {
        key: "lpValueUsd",
        formula: "portfolioUsd * (lpAllocPct / 100) * sqrt(shockRatio) + lpFeesUsd",
      },
      {
        key: "hedgeValueUsd",
        formula:
          "portfolioUsd * (hedgeAllocPct / 100) * (1 + if(solShockPct < 0, abs(solShockPct) * 0.0005, 0.005))",
      },
      {
        key: "spotValueUsd",
        formula: "portfolioUsd * (spotWeightPct / 100) * shockRatio",
      },
      {
        key: "hedgedValueUsd",
        formula: "spotValueUsd + lpValueUsd + hedgeValueUsd",
      },
      { key: "netPnlUsd", formula: "hedgedValueUsd - portfolioUsd" },
      { key: "netPnlVnd", formula: "netPnlUsd * usdToVnd" },
      {
        key: "drawdownPct",
        formula: "pct(hedgedValueUsd - portfolioUsd, max(portfolioUsd, 1))",
      },
      {
        key: "drawdownSavedUsd",
        formula: "hedgedValueUsd - unhedgedValueUsd",
      },
    ],
    widgets: [
      {
        type: "kpi-grid",
        title: "Wallet Stress & Yield Projection",
        items: [
          {
            label: "Hedged Net PnL",
            formula: "netPnlUsd",
            format: "usd_signed",
            positiveWhen: "gt0",
          },
          {
            label: "Net PnL (VND)",
            formula: "netPnlVnd",
            format: "vnd",
            positiveWhen: "gt0",
          },
          {
            label: "Drawdown Saved vs Spot",
            formula: "drawdownSavedUsd",
            format: "usd_signed",
            positiveWhen: "gt0",
          },
          {
            label: "LP Fee Yield",
            formula: "lpFeesUsd",
            format: "usd",
            positiveWhen: "gt0",
          },
        ],
      },
      {
        type: "alert",
        conditionFormula: "drawdownPct <= -20",
        severity: "danger",
        title: "Deep Portfolio Drawdown",
        message:
          "Wallet drawdown exceeds -20% under this SOL shock — increase USDC/PAXG shield allocation.",
        metricFormula: "drawdownPct",
        metricFormat: "pct_signed",
      },
      {
        type: "gauge",
        label: "Hedged Drawdown Severity",
        valueFormula: "max(-drawdownPct, 0)",
        min: 0,
        max: 60,
        warnAt: 12,
        dangerAt: 25,
        format: "pct",
        caption: "Lower drawdown indicates stronger defensive shield during SOL selloffs",
      },
      {
        type: "chart",
        title: "Hedged + LP Portfolio vs Unhedged Spot",
        chartType: "area",
        xVar: "solShockPct",
        xMin: -50,
        xMax: 80,
        steps: 27,
        xLabel: "SOL Shock",
        xFormat: "pct_signed",
        yFormat: "usd_signed",
        referenceXFormula: "solShockPct",
        referenceXLabel: "Shock",
        zeroLine: true,
        series: [
          {
            key: "hedgedPnl",
            label: "Hedged + LP PnL",
            formula: "netPnlUsd",
            color: "emerald",
          },
          {
            key: "spotPnl",
            label: "Unhedged Spot PnL",
            formula: "unhedgedValueUsd - portfolioUsd",
            color: "rose",
          },
        ],
      },
      {
        type: "scenario-table",
        title: "SOL Shock Matrix (USD & VND)",
        rowVar: "solShockPct",
        rowValues: [-50, -30, -15, 0, 30, 80],
        rowLabel: "SOL Shock",
        rowLabelFormat: "pct_signed",
        columns: [
          { label: "SOL Price", formula: "simPrice", format: "price" },
          {
            label: "Hedged PnL",
            formula: "netPnlUsd",
            format: "usd_signed",
            highlightNegative: true,
          },
          {
            label: "PnL (VND)",
            formula: "netPnlVnd",
            format: "vnd",
            highlightNegative: true,
          },
          {
            label: "Saved vs Spot",
            formula: "drawdownSavedUsd",
            format: "usd_signed",
          },
        ],
      },
      {
        type: "breakdown",
        title: "Projected Wallet Allocation",
        items: [
          { label: "Spot Exposure", formula: "spotValueUsd", format: "usd", color: "sky" },
          { label: "CLMM LP + Fees", formula: "lpValueUsd", format: "usd", color: "emerald" },
          { label: "USDC + PAXG Shield", formula: "hedgeValueUsd", format: "usd", color: "amber" },
        ],
      },
    ],
    notes:
      "Simulates real wallet USD equity split across Spot, concentrated LP carry, and low-beta USDC/PAXG defensive reserve.",
  };
}

function detectBespokeGenUiFallback(
  prompt: string,
  pool: SolanaPool | null
): BespokeGenUiFallbackMatch | null {
  const lower = prompt.toLowerCase();
  const sym = pool?.baseSymbol ?? "SOL";

  // 0. Connected / Watch Solana Wallet Portfolio Stress-Test & Yield Allocation
  if (
    /danh mục ví|ví solana|wallet.*portfolio|wallet.*holdings|connected wallet|stress[\s-]?test.*ví|mô phỏng.*ví/i.test(
      lower
    )
  ) {
    const overrides = extractParamOverrides(prompt);
    const totalMatch = prompt.match(/tổng giá trị\s*\$?\s*([\d,]+(?:\.\d+)?)/i);
    const parsedTotal = totalMatch
      ? Number(totalMatch[1].replace(/,/g, ""))
      : overrides.capitalUsd;
    const initialUsd =
      parsedTotal && Number.isFinite(parsedTotal) && parsedTotal >= 100
        ? parsedTotal
        : 25_000;
    return {
      spec: buildWalletPortfolioStressSpec(pool, initialUsd),
      title: `Solana Wallet Stress & Yield App`,
      edgeLabel: "Wallet Stress",
    };
  }

  // 1. Borrowing / Leverage / Kamino / Marginfi / Liquidation / Living Expenses / Cashflow / VND
  if (
    /kamino|marginfi|\bdrift\b|vay\s|borrow|đòn bẩy|leverage|thanh lý|liquidation|chi tiêu|sinh hoạt|living\s*expense|rút.*tháng|monthly\s*withdraw|cashflow|dòng tiền|health\s*factor|\bltv\b|\bvnd\b|triệu\s*(?:đồng|vnd)/i.test(
      lower
    )
  ) {
    const baseSpec = buildLeverageLpCashflowFallbackSpec(pool);
    const overrides = extractParamOverrides(prompt);
    const spec: GenUiAppSpec = overrides.capitalUsd
      ? {
          ...baseSpec,
          inputs: baseSpec.inputs.map((inp) =>
            inp.key === "equityUsd"
              ? {
                  ...inp,
                  max: Math.max(inp.max, overrides.capitalUsd! * 2),
                  defaultValue: clamp(
                    overrides.capitalUsd!,
                    inp.min,
                    Math.max(inp.max, overrides.capitalUsd! * 2)
                  ),
                }
              : inp
          ),
        }
      : baseSpec;
    return {
      spec,
      title: `${sym} Borrow + LP Cashflow Lab`,
      edgeLabel: "Leverage App",
    };
  }

  // 2. Multi-tranche DCA dip ladder / Take-Profit ladder
  if (
    /\bdca\b|rải lệnh|chia lệnh|bắt đáy|dip\s*ladder|ladder|tranche|nhiều mức giá|take[\s-]?profit|chốt lời|\btp1\b|moonbag|bình quân giá/i.test(
      lower
    )
  ) {
    const baseSpec = buildDcaLadderFallbackSpec(pool);
    const overrides = extractParamOverrides(prompt);
    const spec: GenUiAppSpec = overrides.capitalUsd
      ? {
          ...baseSpec,
          inputs: baseSpec.inputs.map((inp) =>
            inp.key === "totalBudgetUsd"
              ? {
                  ...inp,
                  max: Math.max(inp.max, overrides.capitalUsd! * 2),
                  defaultValue: clamp(
                    overrides.capitalUsd!,
                    inp.min,
                    Math.max(inp.max, overrides.capitalUsd! * 2)
                  ),
                }
              : inp
          ),
        }
      : baseSpec;
    return {
      spec,
      title: `${sym} DCA & Exit Ladder App`,
      edgeLabel: "DCA Ladder",
    };
  }

  return null;
}

function resolveNodeGenUiApp(
  spec: DeclarativeNodeSpec,
  prompt: string,
  pool: SolanaPool | null
): GenUiAppSpec | undefined {
  if (spec.kind !== "genui-app") return undefined;
  const normalized = parseAndNormalizeGenUiAppSpec(spec.genUiApp);
  if (normalized) return normalized;
  const fallback = detectBespokeGenUiFallback(prompt, pool);
  return fallback?.spec ?? buildLeverageLpCashflowFallbackSpec(pool);
}

function extractCompareSymbolsFromPrompt(prompt: string): string[] {
  const matches = prompt.match(
    /(?:\$[A-Za-z][A-Za-z0-9]{1,10}\b|\b(?:SOL|ETH|WETH|BTC|cbBTC|WBTC|JUP|WIF|BONK|RAY|RENDER|PYTH|TRUMP|PENGU|FARTCOIN|JTO|ORCA|POPCAT|MEW|BOME|PNUT|KMNO|DRIFT|NVDAx|AAPLx|TSLAx|SPYx|PAXG|AI16Z|GOAT|PIPPIN|ZEREBRO|GRIFFAIN|ALCH|ACT)\b)/gi
  );
  if (!matches) return [];
  const dedup = new Set<string>();
  for (const raw of matches) {
    const sym = raw.replace(/^\$+/, "").trim().toUpperCase();
    if (!sym || KNOWN_STOPWORDS.has(sym)) continue;
    dedup.add(sym);
    if (dedup.size >= 4) break;
  }
  return Array.from(dedup);
}

function resolveNodeCompareConfig(
  spec: DeclarativeNodeSpec,
  prompt: string
): MultiCompareNodeConfig | undefined {
  if (spec.kind !== "multi-compare") return undefined;

  if (spec.compareConfig) {
    const cleanedSymbols = spec.compareConfig.symbols
      ?.map((s) => s.replace(/^\$+/, "").trim().toUpperCase())
      .filter((s) => s.length > 0)
      .slice(0, 4);

    if (cleanedSymbols && cleanedSymbols.length > 0) {
      return {
        symbols: cleanedSymbols,
        ...(spec.compareConfig.preset ? { preset: spec.compareConfig.preset } : {}),
        ...(spec.compareConfig.title ? { title: spec.compareConfig.title } : {}),
      };
    }
    if (spec.compareConfig.preset) {
      return {
        preset: spec.compareConfig.preset,
        ...(spec.compareConfig.title ? { title: spec.compareConfig.title } : {}),
      };
    }
  }

  const lower = prompt.toLowerCase();
  if (/ai[\s-]?meme|memecoin.*ai|hệ\s*ai|meme\s*hot|memecoin/i.test(lower)) {
    return { preset: "ai-meme", title: spec.title || "Top 3 Memecoin AI Solana" };
  }
  if (/rwa|vàng|gold|paxg|nvdax|cổ\s*phiếu/i.test(lower)) {
    return { preset: "rwa", title: spec.title || "Top 3 RWA & Vàng Solana" };
  }

  const symbols = extractCompareSymbolsFromPrompt(prompt);
  if (symbols.length >= 2) {
    return { symbols, title: spec.title || `So sánh ${symbols.join(" · ")}` };
  }

  return { preset: "top", title: spec.title || "Top 3 Pool Solana Live" };
}

function resolveNodeWhaleConfig(
  spec: DeclarativeNodeSpec,
  evidence: GatheredEvidence,
  fallbackPoolAddress: string
): WhaleCatalystNodeConfig | undefined {
  if (spec.kind !== "whale-catalyst") return undefined;
  const pool = evidence.primaryPool;
  const symbol =
    spec.whaleConfig?.symbol?.replace(/^\$+/, "").trim().toUpperCase() ||
    pool?.baseSymbol ||
    undefined;
  const poolAddress =
    spec.whaleConfig?.poolAddress?.trim() ||
    spec.poolAddress ||
    pool?.address ||
    fallbackPoolAddress ||
    undefined;
  const mint = spec.whaleConfig?.mint?.trim() || pool?.baseMint || undefined;

  return {
    ...(symbol ? { symbol } : {}),
    ...(poolAddress ? { poolAddress } : {}),
    ...(mint ? { mint } : {}),
  };
}

function validatePlanGenUiApps(
  plan: LlmActionPlan,
  evidence: GatheredEvidence,
  fallbackPool: SolanaPool | null
): { errors: string[]; hasGenUiNodes: boolean } {
  const errors: string[] = [];
  let hasGenUiNodes = false;
  const marketCtx = buildEvidenceMarketContext(evidence, fallbackPool);

  for (let i = 0; i < plan.newNodes.length; i += 1) {
    const spec = plan.newNodes[i];
    if (spec.kind !== "genui-app") continue;
    hasGenUiNodes = true;
    const normalized = parseAndNormalizeGenUiAppSpec(spec.genUiApp);
    if (!normalized) {
      errors.push(
        `newNodes[${i}].genUiApp is missing or malformed (must be an object with version:"1.0", badge, subtitle, inputs[], optional computed[], and >=1 valid widget in widgets[])`
      );
      continue;
    }
    const evalRes = evaluateGenUiApp(normalized, spec.genUiValues, marketCtx);
    for (const err of evalRes.formulaErrors.slice(0, 10)) {
      errors.push(`newNodes[${i}] (${normalized.badge}): ${err}`);
    }
  }

  return { errors, hasGenUiNodes };
}

function materializeActionPlan(params: {
  plan: LlmActionPlan;
  currentGraph: WhiteboardGraphState;
  activePoolAddress: string;
  evidence: GatheredEvidence;
  prompt: string;
  overrides: ExtractedOverrides;
  plannerSource: "llm" | "local";
  toolTrace: AgentToolStep[];
}): AgentGenUiResponse {
  const {
    plan,
    currentGraph,
    activePoolAddress,
    evidence,
    prompt,
    overrides,
    plannerSource,
    toolTrace,
  } = params;

  const isVi = isVietnamesePrompt(prompt);
  const resolvedPoolAddress =
    evidence.primaryPool?.address ||
    activePoolAddress ||
    currentGraph.nodes.find((n) => n.poolAddress)?.poolAddress ||
    "";
  const resolvedSymbol =
    evidence.primaryPool?.baseSymbol ||
    evidence.risk?.symbol ||
    extractTargetTokenSymbol(prompt) ||
    "SOL";

  const baseParams = normalizeNodeParams({
    ...(currentGraph.nodes[0]?.params ?? DEFAULT_NODE_PARAMS),
    ...(evidence.volatility
      ? {
          rangeMinPct: evidence.volatility.suggestedRangeMinPct,
          rangeMaxPct: evidence.volatility.suggestedRangeMaxPct,
        }
      : {}),
    ...overrides,
    ...(plan.paramUpdates ?? {}),
  });

  // Safety guardrail: if currentGraph is non-empty and user asks a follow-up on ANY pool
  // already mounted on the board (supports multi-coin Spatial Whiteboard!), never wipe upstream nodes!
  let effectiveAction = plan.action;
  const rootNodes = currentGraph.nodes.filter((n) => n.kind === "pool-root");
  const isSamePoolFollowUp =
    currentGraph.nodes.length > 0 &&
    (!evidence.primaryPool ||
      rootNodes.length === 0 ||
      rootNodes.some(
        (rn) =>
          !rn.poolAddress ||
          rn.poolAddress === evidence.primaryPool?.address ||
          (poolMetadataCache.get(rn.poolAddress)?.baseSymbol?.toUpperCase() ?? "") ===
            evidence.primaryPool?.baseSymbol.toUpperCase()
      ));

  const lower = prompt.toLowerCase();
  const promptGenUiFallback = detectBespokeGenUiFallback(prompt, evidence.primaryPool);
  const promptCustomCalc = detectCustomCalcFromPrompt(prompt, evidence.primaryPool);
  const asksNewAnalyticalAngle =
    Boolean(promptGenUiFallback) ||
    Boolean(promptCustomCalc) ||
    /\blp\b|clmm|rải lp|lọt khung|monte carlo|sập|crash|shock|phòng vệ|hedge|jupiter|trượt giá|rug|safety|x-ray|xray|token-2022|rwa|rổ|vàng|paxg|nối thêm|thêm bảng|thêm node|micro[\s-]?app|thanh trượt|thêm cột|kamino|marginfi|vay|borrow|thanh lý|liquidation|dca|chốt lời|take[\s-]?profit|vnd|cá voi|whale|gom mạnh|đột biến|spike|catalyst|so sánh.*(?:volume|holders|memecoin|coin|token|chart|rsi)|ai[\s-]?meme/i.test(
      lower
    );

  const existingGenUiNodes = currentGraph.nodes.filter(
    (n) => n.kind === "genui-app"
  );
  const asksModifyExistingMicroApp =
    existingGenUiNodes.length > 0 &&
    /chỉnh sửa\s*micro[\s-]?app|sửa\s*micro[\s-]?app|cập nhật\s*micro[\s-]?app|nâng cấp\s*micro[\s-]?app|thêm\s+thanh\s*trượt|thêm\s+cột|đổi\s+(?:hiển\s+thị\s+)?sang\s+vnd|update\s+micro[\s-]?app|edit\s+micro[\s-]?app|add\s+(?:a\s+)?slider|add\s+(?:a\s+)?column/i.test(
      lower
    );

  // If user clearly asked to evolve an existing Micro-App and LLM chose tail_chain with a genui-app, upgrade in place!
  if (
    effectiveAction === "tail_chain" &&
    asksModifyExistingMicroApp &&
    plan.newNodes.some((s) => s.kind === "genui-app")
  ) {
    effectiveAction = "update_genui";
  }

  if (
    effectiveAction === "replace" &&
    isSamePoolFollowUp &&
    !/reset|tạo lại từ đầu|làm mới bảng|new board/i.test(lower)
  ) {
    effectiveAction = "tail_chain";
  }

  // Guardrail: if user explicitly asked an analytical follow-up (e.g. GenUI app, Goal-Seek, LP barrier or -25% crash)
  // on a non-empty graph and LLM returned mutate_params, promote to tail_chain so the chain grows!
  let effectiveNewNodes = [...plan.newNodes];
  if (
    effectiveAction === "mutate_params" &&
    currentGraph.nodes.length > 0 &&
    asksNewAnalyticalAngle &&
    !/^(đổi vốn|tăng vốn|giảm vốn|set capital|change capital)/i.test(lower.trim())
  ) {
    effectiveAction = "tail_chain";
    if (effectiveNewNodes.length === 0) {
      if (promptGenUiFallback) {
        effectiveNewNodes = [
          {
            kind: "genui-app",
            title: promptGenUiFallback.title,
            edgeLabel: promptGenUiFallback.edgeLabel,
            agentReasoning: buildReasoningForKind(
              "genui-app",
              evidence,
              baseParams,
              undefined,
              promptGenUiFallback.spec
            ),
            poolAddress: resolvedPoolAddress,
            params: baseParams,
            genUiApp: promptGenUiFallback.spec,
          },
        ];
      } else {
        const inferredKind = promptCustomCalc
          ? "custom-calc"
          : inferFollowUpNodeKind(lower);
        effectiveNewNodes = [
          {
            kind: inferredKind,
            title:
              inferredKind === "custom-calc" && promptCustomCalc
                ? customCalcTitleForMode(promptCustomCalc.mode)
                : NODE_KIND_META[inferredKind].defaultTitle,
            edgeLabel: NODE_KIND_META[inferredKind].shortLabel,
            agentReasoning: buildReasoningForKind(
              inferredKind,
              evidence,
              baseParams,
              promptCustomCalc ?? undefined
            ),
            poolAddress: resolvedPoolAddress,
            params: baseParams,
            ...(promptCustomCalc ? { customCalc: promptCustomCalc } : {}),
          },
        ];
      }
    }
  }

  // Case 0: In-Place Dynamic GenUI Micro-App Evolution (`action === "update_genui"`)
  if (effectiveAction === "update_genui") {
    const targetNode =
      (plan.targetNodeId
        ? currentGraph.nodes.find(
            (n) => n.id === plan.targetNodeId && n.kind === "genui-app"
          )
        : undefined) ??
      existingGenUiNodes[existingGenUiNodes.length - 1];

    if (targetNode) {
      const incomingSpec =
        effectiveNewNodes.find((s) => s.kind === "genui-app") ??
        effectiveNewNodes[0];
      const normalizedSpec =
        (incomingSpec
          ? parseAndNormalizeGenUiAppSpec(incomingSpec.genUiApp)
          : null) ??
        targetNode.genUiApp ??
        promptGenUiFallback?.spec ??
        buildLeverageLpCashflowFallbackSpec(evidence.primaryPool);

      const updatedParams = normalizeNodeParams({
        ...targetNode.params,
        ...(incomingSpec?.params ?? {}),
        ...overrides,
        ...(plan.paramUpdates ?? {}),
      });

      const mergedValues = mergeCompatibleGenUiValues(
        normalizedSpec,
        incomingSpec?.genUiValues ?? targetNode.genUiValues,
        targetNode.genUiApp
      );

      const updatedNodes = currentGraph.nodes.map((node) => {
        if (node.id !== targetNode.id) return node;
        return {
          ...node,
          title: incomingSpec?.title?.trim() || node.title,
          agentReasoning:
            incomingSpec?.agentReasoning?.trim() ||
            buildReasoningForKind(
              "genui-app",
              evidence,
              updatedParams,
              undefined,
              normalizedSpec
            ),
          params: updatedParams,
          genUiApp: normalizedSpec,
          genUiValues: mergedValues,
        };
      });

      const allHavePositions = updatedNodes.every(
        (n) =>
          n.position &&
          Number.isFinite(n.position.x) &&
          Number.isFinite(n.position.y)
      );
      const nextGraph: WhiteboardGraphState = allHavePositions
        ? { nodes: updatedNodes, edges: [...currentGraph.edges] }
        : applyDagreLayout(
            { nodes: updatedNodes, edges: [...currentGraph.edges] },
            "LR"
          );

      const followUpPrompts =
        plan.followUpPrompts && plan.followUpPrompts.length >= 2
          ? plan.followUpPrompts.slice(0, 3)
          : buildDynamicFollowUpPrompts(
              nextGraph,
              resolvedSymbol,
              updatedParams.capitalUsd,
              isVi
            );

      return {
        action: "update_genui",
        reply: plan.reply,
        toolTrace,
        followUpPrompts,
        newlyAddedNodeIds: [targetNode.id],
        nextGraph,
        ...(plan.suggestedPreset ? { suggestedPreset: plan.suggestedPreset } : {}),
        ...(plan.filterQuery ? { filterQuery: plan.filterQuery } : {}),
        plannerSource,
      };
    }

    // No existing genui-app node on board -> promote cleanly to tail_chain (or replace if empty)
    effectiveAction = currentGraph.nodes.length > 0 ? "tail_chain" : "replace";
  }

  // Case 1: Pure Parameter Mutation
  if (effectiveAction === "mutate_params" && currentGraph.nodes.length > 0) {
    const mutatedNodes = currentGraph.nodes.map((node) => ({
      ...node,
      params: normalizeNodeParams({
        ...node.params,
        ...overrides,
        ...(plan.paramUpdates ?? {}),
      }),
    }));
    const nextGraph = applyDagreLayout(
      { nodes: mutatedNodes, edges: [...currentGraph.edges] },
      "LR"
    );
    const followUpPrompts =
      plan.followUpPrompts && plan.followUpPrompts.length >= 2
        ? plan.followUpPrompts.slice(0, 3)
        : buildDynamicFollowUpPrompts(nextGraph, resolvedSymbol, baseParams.capitalUsd, isVi);

    return {
      action: "mutate_params",
      reply: plan.reply,
      toolTrace,
      followUpPrompts,
      newlyAddedNodeIds: [],
      nextGraph,
      ...(plan.suggestedPreset ? { suggestedPreset: plan.suggestedPreset } : {}),
      ...(plan.filterQuery ? { filterQuery: plan.filterQuery } : {}),
      plannerSource,
    };
  }

  // Case 2: Parallel Branching (What-If Compare)
  if (effectiveAction === "branch") {
    const existingRoot = currentGraph.nodes.find((n) => n.kind === "pool-root");
    const rootId = existingRoot
      ? sanitizeNodeId(existingRoot.id, "node_pool")
      : "node_pool_root";
    const rootNode: WhiteboardNodeItem = existingRoot
      ? {
          ...existingRoot,
          poolAddress: existingRoot.poolAddress || resolvedPoolAddress,
          params: normalizeNodeParams({ ...existingRoot.params, ...overrides }),
        }
      : {
          id: rootId,
          kind: "pool-root",
          title: `${resolvedSymbol} Pool Anchor`,
          agentReasoning: buildReasoningForKind("pool-root", evidence, baseParams),
          poolAddress: resolvedPoolAddress,
          collapsed: false,
          params: baseParams,
        };

    const branchSpecs = effectiveNewNodes.filter((s) => s.kind !== "pool-root");
    const nodes: WhiteboardNodeItem[] = [rootNode];
    const edges: WhiteboardEdgeItem[] = [];
    const usedNodeIds = new Set<string>([rootId]);
    const usedEdgeIds = new Set<string>();
    const newlyAddedNodeIds: string[] = [];

    // Group specs by branchLabel (defaulting to 2 branches if LLM emitted 2+ nodes)
    const grouped = new Map<string, DeclarativeNodeSpec[]>();
    if (branchSpecs.length >= 2) {
      branchSpecs.forEach((spec, idx) => {
        const key =
          spec.branchLabel?.trim() ||
          (idx % 2 === 0 ? "Branch A" : "Branch B");
        const arr = grouped.get(key) ?? [];
        arr.push({ ...spec, branchLabel: key });
        grouped.set(key, arr);
      });
    } else {
      // Fallback 2-branch Tight vs Wide LP
      grouped.set("Branch A · Tight LP", [
        {
          kind: "clmm-monte-carlo",
          title: "Tight CLMM Range",
          branchLabel: "Branch A · Tight LP",
          edgeLabel: "Tight LP",
          agentReasoning: `Tight [-8%, +10%] · Higher fee efficiency`,
          params: { ...baseParams, rangeMinPct: -8, rangeMaxPct: 10 },
        },
        {
          kind: "stress-hedge",
          title: "Tight LP Shield",
          branchLabel: "Branch A · Tight LP",
          edgeLabel: "Shock",
          agentReasoning: `Stress ${baseParams.shockPct}% SOL · 20% Hedge`,
          params: { ...baseParams, rangeMinPct: -8, rangeMaxPct: 10, hedgeShiftPct: 20 },
        },
      ]);
      grouped.set("Branch B · Wide LP", [
        {
          kind: "clmm-monte-carlo",
          title: "Wide CLMM Range",
          branchLabel: "Branch B · Wide LP",
          edgeLabel: "Wide LP",
          agentReasoning: `Wide [-25%, +35%] · Higher in-range survival`,
          params: { ...baseParams, rangeMinPct: -25, rangeMaxPct: 35 },
        },
        {
          kind: "stress-hedge",
          title: "Wide LP Shield",
          branchLabel: "Branch B · Wide LP",
          edgeLabel: "Shock",
          agentReasoning: `Stress ${baseParams.shockPct}% SOL · 35% Hedge`,
          params: { ...baseParams, rangeMinPct: -25, rangeMaxPct: 35, hedgeShiftPct: 35 },
        },
      ]);
    }

    for (const [label, specs] of grouped.entries()) {
      let prevId = rootId;
      for (let i = 0; i < specs.length; i += 1) {
        const spec = specs[i];
        const newId = createUniqueNodeId(
          NODE_KIND_META[spec.kind].idPrefix,
          usedNodeIds
        );
        usedNodeIds.add(newId);
        newlyAddedNodeIds.push(newId);

        const nodeParams = normalizeNodeParams({
          ...baseParams,
          ...(spec.params ?? {}),
        });
        const resolvedCalc = resolveNodeCustomCalc(spec, prompt, evidence.primaryPool);
        const resolvedGenUi = resolveNodeGenUiApp(spec, prompt, evidence.primaryPool);
        const resolvedGenUiValues = resolvedGenUi
          ? mergeCompatibleGenUiValues(resolvedGenUi, spec.genUiValues)
          : undefined;
        const resolvedPool =
          spec.poolAddress || rootNode.poolAddress || resolvedPoolAddress;
        const resolvedCompare = resolveNodeCompareConfig(spec, prompt);
        const resolvedWhale = resolveNodeWhaleConfig(spec, evidence, resolvedPool);
        const isExpandedByDefault =
          spec.kind === "whale-catalyst" || spec.kind === "multi-compare";
        nodes.push({
          id: newId,
          kind: spec.kind,
          title: spec.title || NODE_KIND_META[spec.kind].defaultTitle,
          branchLabel: label,
          agentReasoning:
            spec.agentReasoning?.trim() ||
            buildReasoningForKind(
              spec.kind,
              evidence,
              nodeParams,
              resolvedCalc,
              resolvedGenUi
            ),
          poolAddress: resolvedPool,
          collapsed: false,
          ...(isExpandedByDefault ? { expanded: true } : {}),
          params: nodeParams,
          ...(resolvedCalc ? { customCalc: resolvedCalc } : {}),
          ...(resolvedGenUi ? { genUiApp: resolvedGenUi, genUiValues: resolvedGenUiValues } : {}),
          ...(resolvedCompare ? { compareConfig: resolvedCompare } : {}),
          ...(resolvedWhale ? { whaleConfig: resolvedWhale } : {}),
        });

        const edgeId = createUniqueNodeId(`edge_${prevId}_${newId}`, usedEdgeIds);
        usedEdgeIds.add(edgeId);
        edges.push({
          id: edgeId,
          source: prevId,
          target: newId,
          label: i === 0 ? spec.edgeLabel || label : spec.edgeLabel || NODE_KIND_META[spec.kind].shortLabel,
        });
        prevId = newId;
      }
    }

    const nextGraph = applyDagreLayout({ nodes, edges }, "LR");
    const followUpPrompts =
      plan.followUpPrompts && plan.followUpPrompts.length >= 2
        ? plan.followUpPrompts.slice(0, 3)
        : buildDynamicFollowUpPrompts(nextGraph, resolvedSymbol, baseParams.capitalUsd, isVi);

    return {
      action: "branch",
      reply: plan.reply,
      toolTrace,
      followUpPrompts,
      newlyAddedNodeIds,
      nextGraph,
      ...(plan.suggestedPreset ? { suggestedPreset: plan.suggestedPreset } : {}),
      ...(plan.filterQuery ? { filterQuery: plan.filterQuery } : {}),
      plannerSource,
    };
  }

  // Case 3: True Tail-Chaining ("hỏi tiếp để đẻ thêm bảng nối vào đuôi")
  if (effectiveAction === "tail_chain" && currentGraph.nodes.length > 0) {
    const tailLeaf = getTailLeafNode(currentGraph, resolvedPoolAddress);
    const nodes = [...currentGraph.nodes];
    const edges = [...currentGraph.edges];
    const usedNodeIds = new Set(nodes.map((n) => n.id));
    const usedEdgeIds = new Set(edges.map((e) => e.id));
    const newlyAddedNodeIds: string[] = [];

    let specsToAppend = effectiveNewNodes.filter((s) => s.kind !== "pool-root").slice(0, 2);
    if (specsToAppend.length === 0) {
      if (promptGenUiFallback) {
        specsToAppend = [
          {
            kind: "genui-app",
            title: promptGenUiFallback.title,
            edgeLabel: promptGenUiFallback.edgeLabel,
            agentReasoning: buildReasoningForKind(
              "genui-app",
              evidence,
              baseParams,
              undefined,
              promptGenUiFallback.spec
            ),
            poolAddress: tailLeaf?.poolAddress || resolvedPoolAddress,
            params: baseParams,
            genUiApp: promptGenUiFallback.spec,
          },
        ];
      } else {
        const fallbackKind: WhiteboardNodeKind = promptCustomCalc
          ? "custom-calc"
          : inferFollowUpNodeKind(lower);
        specsToAppend = [
          {
            kind: fallbackKind,
            title:
              fallbackKind === "custom-calc" && promptCustomCalc
                ? customCalcTitleForMode(promptCustomCalc.mode)
                : NODE_KIND_META[fallbackKind].defaultTitle,
            edgeLabel: NODE_KIND_META[fallbackKind].shortLabel,
            agentReasoning: buildReasoningForKind(
              fallbackKind,
              evidence,
              baseParams,
              promptCustomCalc ?? undefined
            ),
            poolAddress: tailLeaf?.poolAddress || resolvedPoolAddress,
            params: baseParams,
            ...(promptCustomCalc ? { customCalc: promptCustomCalc } : {}),
          },
        ];
      }
    }

    let anchorId = tailLeaf?.id ?? nodes[nodes.length - 1].id;
    const anchorPool = tailLeaf?.poolAddress || resolvedPoolAddress;

    for (const spec of specsToAppend) {
      const newId = createUniqueNodeId(
        NODE_KIND_META[spec.kind].idPrefix,
        usedNodeIds
      );
      usedNodeIds.add(newId);
      newlyAddedNodeIds.push(newId);

      const nodeParams = normalizeNodeParams({
        ...baseParams,
        ...(spec.params ?? {}),
        ...overrides,
      });
      const resolvedCalc = resolveNodeCustomCalc(spec, prompt, evidence.primaryPool);
      const resolvedGenUi = resolveNodeGenUiApp(spec, prompt, evidence.primaryPool);
      const resolvedGenUiValues = resolvedGenUi
        ? mergeCompatibleGenUiValues(resolvedGenUi, spec.genUiValues)
        : undefined;
      const resolvedPool = spec.poolAddress || anchorPool;
      const resolvedCompare = resolveNodeCompareConfig(spec, prompt);
      const resolvedWhale = resolveNodeWhaleConfig(spec, evidence, resolvedPool);
      const isExpandedByDefault =
        spec.kind === "whale-catalyst" || spec.kind === "multi-compare";

      nodes.push({
        id: newId,
        kind: spec.kind,
        title: spec.title || NODE_KIND_META[spec.kind].defaultTitle,
        ...(spec.branchLabel ? { branchLabel: spec.branchLabel } : {}),
        agentReasoning:
          spec.agentReasoning?.trim() ||
          buildReasoningForKind(
            spec.kind,
            evidence,
            nodeParams,
            resolvedCalc,
            resolvedGenUi
          ),
        poolAddress: resolvedPool,
        collapsed: false,
        ...(isExpandedByDefault ? { expanded: true } : {}),
        params: nodeParams,
        ...(resolvedCalc ? { customCalc: resolvedCalc } : {}),
        ...(resolvedGenUi ? { genUiApp: resolvedGenUi, genUiValues: resolvedGenUiValues } : {}),
        ...(resolvedCompare ? { compareConfig: resolvedCompare } : {}),
        ...(resolvedWhale ? { whaleConfig: resolvedWhale } : {}),
      });

      const edgeId = createUniqueNodeId(`edge_${anchorId}_${newId}`, usedEdgeIds);
      usedEdgeIds.add(edgeId);
      edges.push({
        id: edgeId,
        source: anchorId,
        target: newId,
        label: spec.edgeLabel || NODE_KIND_META[spec.kind].shortLabel,
      });

      anchorId = newId;
    }

    const nextGraph = applyDagreLayout({ nodes, edges }, "LR");
    const followUpPrompts =
      plan.followUpPrompts && plan.followUpPrompts.length >= 2
        ? plan.followUpPrompts.slice(0, 3)
        : buildDynamicFollowUpPrompts(nextGraph, resolvedSymbol, baseParams.capitalUsd, isVi);

    return {
      action: "tail_chain",
      reply: plan.reply,
      toolTrace,
      followUpPrompts,
      newlyAddedNodeIds,
      nextGraph,
      ...(plan.suggestedPreset ? { suggestedPreset: plan.suggestedPreset } : {}),
      ...(plan.filterQuery ? { filterQuery: plan.filterQuery } : {}),
      plannerSource,
    };
  }

  // Case 4: Fresh Data-First Board Spawn (`action === "replace"` or empty board)
  let specs = effectiveNewNodes.slice(0, 3);
  if (specs.length === 0) {
    specs = [
      {
        kind: "pool-root",
        title: `${resolvedSymbol} Pool Anchor`,
        agentReasoning: buildReasoningForKind("pool-root", evidence, baseParams),
        poolAddress: resolvedPoolAddress,
        params: baseParams,
      },
      {
        kind: "clmm-monte-carlo",
        title: "CLMM Monte Carlo Lab",
        edgeLabel: "90d Vol LP",
        agentReasoning: buildReasoningForKind("clmm-monte-carlo", evidence, baseParams),
        poolAddress: resolvedPoolAddress,
        params: baseParams,
      },
    ];
  }

  // Ensure first node is pool-root so every board anchors cleanly to the live pool
  if (specs[0].kind !== "pool-root") {
    specs = [
      {
        kind: "pool-root",
        title: `${resolvedSymbol} Pool Anchor`,
        agentReasoning: buildReasoningForKind("pool-root", evidence, baseParams),
        poolAddress: resolvedPoolAddress,
        params: baseParams,
      },
      ...specs.filter((s) => s.kind !== "pool-root").slice(0, 2),
    ];
  }

  const nodes: WhiteboardNodeItem[] = [];
  const edges: WhiteboardEdgeItem[] = [];
  const usedNodeIds = new Set<string>();
  const usedEdgeIds = new Set<string>();
  const newlyAddedNodeIds: string[] = [];

  for (let i = 0; i < specs.length; i += 1) {
    const spec = specs[i];
    const idPrefix = i === 0 ? "node_pool_root" : NODE_KIND_META[spec.kind].idPrefix;
    const newId =
      i === 0 && !usedNodeIds.has("node_pool_root")
        ? "node_pool_root"
        : createUniqueNodeId(idPrefix, usedNodeIds);
    usedNodeIds.add(newId);
    newlyAddedNodeIds.push(newId);

    const nodeParams = normalizeNodeParams({
      ...baseParams,
      ...(spec.params ?? {}),
      ...overrides,
    });
    const resolvedCalc = resolveNodeCustomCalc(spec, prompt, evidence.primaryPool);
    const resolvedGenUi = resolveNodeGenUiApp(spec, prompt, evidence.primaryPool);
    const resolvedGenUiValues = resolvedGenUi
      ? mergeCompatibleGenUiValues(resolvedGenUi, spec.genUiValues)
      : undefined;
    const resolvedPool = spec.poolAddress || resolvedPoolAddress;
    const resolvedCompare = resolveNodeCompareConfig(spec, prompt);
    const resolvedWhale = resolveNodeWhaleConfig(spec, evidence, resolvedPool);
    const isExpandedByDefault =
      spec.kind === "whale-catalyst" || spec.kind === "multi-compare";

    nodes.push({
      id: newId,
      kind: spec.kind,
      title: spec.title || NODE_KIND_META[spec.kind].defaultTitle,
      ...(spec.branchLabel ? { branchLabel: spec.branchLabel } : {}),
      agentReasoning:
        spec.agentReasoning?.trim() ||
        buildReasoningForKind(
          spec.kind,
          evidence,
          nodeParams,
          resolvedCalc,
          resolvedGenUi
        ),
      poolAddress: resolvedPool,
      collapsed: false,
      ...(isExpandedByDefault ? { expanded: true } : {}),
      params: nodeParams,
      ...(resolvedCalc ? { customCalc: resolvedCalc } : {}),
      ...(resolvedGenUi ? { genUiApp: resolvedGenUi, genUiValues: resolvedGenUiValues } : {}),
      ...(resolvedCompare ? { compareConfig: resolvedCompare } : {}),
      ...(resolvedWhale ? { whaleConfig: resolvedWhale } : {}),
    });

    if (i > 0) {
      const prevId = nodes[i - 1].id;
      const edgeId = createUniqueNodeId(`edge_${prevId}_${newId}`, usedEdgeIds);
      usedEdgeIds.add(edgeId);
      edges.push({
        id: edgeId,
        source: prevId,
        target: newId,
        label: spec.edgeLabel || NODE_KIND_META[spec.kind].shortLabel,
      });
    }
  }

  const nextGraph = applyDagreLayout({ nodes, edges }, "LR");
  const followUpPrompts =
    plan.followUpPrompts && plan.followUpPrompts.length >= 2
      ? plan.followUpPrompts.slice(0, 3)
      : buildDynamicFollowUpPrompts(nextGraph, resolvedSymbol, baseParams.capitalUsd, isVi);

  return {
    action: "replace",
    reply: plan.reply,
    toolTrace,
    followUpPrompts,
    newlyAddedNodeIds,
    nextGraph,
    ...(plan.suggestedPreset ? { suggestedPreset: plan.suggestedPreset } : {}),
    ...(plan.filterQuery ? { filterQuery: plan.filterQuery } : {}),
    plannerSource,
  };
}

function customCalcTitleForMode(mode: CustomCalcConfig["mode"]): string {
  if (mode === "bag-recovery") return "Bag Recovery vs DCA Solver";
  if (mode === "rwa-weekend-arb") return "RWA TradFi Spread Solver";
  return "LP Goal-Seek Capital Solver";
}

function inferFollowUpNodeKind(lower: string): WhiteboardNodeKind {
  if (
    /danh mục ví|ví solana|wallet.*portfolio|wallet.*holdings|kamino|marginfi|\bdrift\b|vay\s|borrow|đòn bẩy|leverage|thanh lý|liquidation|chi tiêu|sinh hoạt|living\s*expense|rút.*tháng|cashflow|dòng tiền|health\s*factor|\bltv\b|\bvnd\b|\bdca\b|rải lệnh|chia lệnh|bắt đáy|ladder|tranche|take[\s-]?profit|chốt lời|\btp1\b|moonbag|micro[\s-]?app/i.test(
      lower
    )
  ) {
    return "genui-app";
  }
  if (
    /ví\s*cá\s*voi|cá\s*voi\s*(?:gom|mua|xả|tích\s*lũy)|whale\s*(?:buy|accum|catalyst|flow|tracker|spike)|nến\s*(?:tăng\s*mạnh|vọt|đột\s*biến|spike)|candle\s*spike|catalyst|tin\s*tức.*nến/i.test(
      lower
    )
  ) {
    return "whale-catalyst";
  }
  if (
    /(?:so\s*sánh|compare)\s+.*(?:volume|vol|holders|memecoin|hệ\s*ai|ai[\s-]?meme|biểu\s*đồ|chart|3\s*con|top\s*3|rsi)|(?:3\s*(?:con\s*)?memecoin|ai[\s-]?meme)/i.test(
      lower
    )
  ) {
    return "multi-compare";
  }
  if (
    /cần\s*(?:tối thiểu\s*)?bao nhiêu vốn|kiếm\s*\$?\s*[\d,]+.*(?:tháng|month)|goal[\s-]?seek|rủi ro văng khung|đu đỉnh|kẹp hàng|gỡ lỗ|về bờ|bag recovery|lệch giá|depeg|chênh lệch\s*(?:nasdaq|tradfi)/i.test(
      lower
    )
  ) {
    return "custom-calc";
  }
  if (/sập|crash|shock|stress|phòng vệ|hedge|shield|domino|lỗ bao nhiêu/i.test(lower)) {
    return "stress-hedge";
  }
  if (/jupiter|trượt giá|slippage|đường đi|route|routing|mua thẳng|split/i.test(lower)) {
    return "jupiter-routing";
  }
  if (/rug|safety|x-ray|xray|token-2022|delegate|cá mập|whale|honeypot|an toàn/i.test(lower)) {
    return "safety-xray";
  }
  if (/rwa|rổ|vàng|paxg|basket|danh mục|portfolio|backtest/i.test(lower)) {
    return "rwa-basket";
  }
  return "clmm-monte-carlo";
}

function buildReasoningForKind(
  kind: WhiteboardNodeKind,
  evidence: GatheredEvidence,
  params: WhiteboardNodeParams,
  customCalc?: CustomCalcConfig,
  genUiApp?: GenUiAppSpec
): string {
  const pool = evidence.primaryPool;
  const risk = evidence.risk;
  const jup = evidence.jupiter;
  const vol = evidence.volatility;

  switch (kind) {
    case "pool-root": {
      if (pool) {
        const jupStr = jup
          ? ` · Impact ${jup.quote.jupiterPriceImpactPct.toFixed(2)}%`
          : "";
        return `Live CoinGecko: TVL ${formatUsdCompact(pool.reserveUsd)} · Health ${pool.healthScore}/100${jupStr}`;
      }
      return `Live Solana Pool Anchor · Capital ${formatUsdCompact(params.capitalUsd)}`;
    }
    case "safety-xray": {
      if (risk) {
        if (risk.onChain.permanentDelegate) {
          const top10 =
            risk.effectiveTop10Pct !== null
              ? ` · Top-10 ${risk.effectiveTop10Pct.toFixed(0)}%`
              : "";
          return `Auto-spawned: Token-2022 PermanentDelegate${top10}`;
        }
        if (risk.onChain.transferFeeBps && risk.onChain.transferFeeBps > 0) {
          return `Auto-spawned: Token-2022 TransferFee ${risk.onChain.transferFeeBps} bps`;
        }
        return `Auto-spawned: Risk ${risk.unified.riskScore}/100 (${risk.unified.verdict}) · ${risk.coingecko.anomalousTradesCount} anomalies`;
      }
      return "Auto-spawned: Solana RPC Token-2022 & whale audit";
    }
    case "jupiter-routing": {
      if (jup) {
        const splitStr =
          jup.recommendedSplits > 1 ? ` · Split ${jup.recommendedSplits}x` : "";
        return `Auto-spawned: Slippage ${jup.quote.jupiterPriceImpactPct.toFixed(2)}% (pool ${jup.quote.singlePoolImpactPct.toFixed(2)}%)${splitStr}`;
      }
      return `Auto-spawned: Jupiter multi-hop audit for ${formatUsdCompact(params.capitalUsd)}`;
    }
    case "clmm-monte-carlo": {
      if (vol) {
        return `Auto-spawned: 90d σ ${vol.sigmaAnnualPct}%/yr → [${params.rangeMinPct}%, +${params.rangeMaxPct}%]`;
      }
      return `Tail-chained: ${params.horizonDays}d CLMM Monte Carlo [${params.rangeMinPct}%, +${params.rangeMaxPct}%]`;
    }
    case "rwa-basket": {
      const top10 =
        risk?.effectiveTop10Pct !== null && risk?.effectiveTop10Pct !== undefined
          ? ` · Top-10 ${risk.effectiveTop10Pct.toFixed(0)}%`
          : "";
      return `Auto-spawned: RWA diversification (${params.goldWeightPct}% PAXG / ${params.usdcWeightPct}% USDC)${top10}`;
    }
    case "stress-hedge": {
      return `Tail-chained: SOL ${params.shockPct}% shockwave · ${params.hedgeShiftPct}% PAXG/USDC shield`;
    }
    case "custom-calc": {
      const cfg =
        customCalc ?? createDefaultCustomCalcConfig("goal-seek-lp", pool);
      const solved = evaluateCustomCalc(cfg, pool);
      return `Bespoke Solver: ${solved.primaryPill}`;
    }
    case "genui-app": {
      const spec = genUiApp ?? buildLeverageLpCashflowFallbackSpec(pool);
      const marketCtx = buildEvidenceMarketContext(evidence, pool);
      const evaluated = evaluateGenUiApp(spec, undefined, marketCtx);
      if (evaluated.primaryPill) {
        return `AI Micro-App: ${evaluated.primaryPill.label} ${evaluated.primaryPill.value} · ${spec.inputs.length} controls`;
      }
      return `AI Micro-App: ${spec.badge} · ${spec.inputs.length} inputs · ${spec.widgets.length} widgets`;
    }
    case "whale-catalyst": {
      const sym = pool?.baseSymbol ?? "SOL";
      return `Cross-Tab Radar: ${sym} 48×15m spikes · Top-3 net whale accumulators`;
    }
    case "multi-compare": {
      return "Live Multi-Compare: 3 charts · RSI-14 · Vol/TVL · Top-10 holders";
    }
  }
}

// ============================================================================
// DATA-FIRST DETERMINISTIC FALLBACK (Executes REAL Live Data Tools First!)
// ============================================================================

async function runDataFirstLocalFallback(params: {
  prompt: string;
  currentGraph: WhiteboardGraphState;
  activePoolAddress: string;
  runner: AgentToolRunner;
  overrides: ExtractedOverrides;
}): Promise<AgentGenUiResponse> {
  const { prompt, currentGraph, activePoolAddress, runner, overrides } = params;
  const lower = prompt.toLowerCase();
  const isVi = isVietnamesePrompt(prompt);
  const capitalUsd =
    overrides.capitalUsd ??
    currentGraph.nodes[0]?.params.capitalUsd ??
    DEFAULT_NODE_PARAMS.capitalUsd;

  const mentionedToken = extractTargetTokenSymbol(prompt);
  const currentRootAddress =
    activePoolAddress ||
    currentGraph.nodes.find((n) => n.poolAddress)?.poolAddress ||
    "";
  const currentPoolMeta = currentRootAddress
    ? await resolvePoolByAddress(currentRootAddress)
    : null;

  // Check if any existing pool-root card on a multi-card whiteboard already matches mentionedToken
  let matchedExistingBoardPool: SolanaPool | null = null;
  if (mentionedToken && currentGraph.nodes.length > 0) {
    const rootAddrs = Array.from(
      new Set(
        currentGraph.nodes
          .filter((n) => n.kind === "pool-root" && n.poolAddress)
          .map((n) => n.poolAddress)
      )
    );
    const resolvedRoots = await Promise.all(
      rootAddrs.map((addr) => resolvePoolByAddress(addr))
    );
    matchedExistingBoardPool =
      resolvedRoots.find(
        (p) =>
          p !== null &&
          p.baseSymbol.toUpperCase() === mentionedToken.toUpperCase()
      ) ?? null;
  }

  const isSwitchingToken =
    Boolean(mentionedToken) &&
    matchedExistingBoardPool === null &&
    currentPoolMeta !== null &&
    mentionedToken!.toUpperCase() !== currentPoolMeta.baseSymbol.toUpperCase() &&
    !/sập|crash|shock|phòng vệ/i.test(lower);

  const isEmptyOrNewAnalysis =
    currentGraph.nodes.length === 0 || isSwitchingToken;

  const isBranchIntent =
    /so sánh|tách\s*(?:thêm\s*)?2\s*nhánh|2\s*nhánh|rẽ nhánh|what[\s-]?if|\bbranch\b|\bcompare\b|tight\s+vs\s+wide|spot\s+vs\s+lp|mua thẳng\s+vs|đọ\s+mua/i.test(
      lower
    );

  // 1. Ensure live pool data is fetched first!
  if (!runner.evidence.primaryPool) {
    if (matchedExistingBoardPool) {
      runner.evidence.primaryPool = matchedExistingBoardPool;
      runner.evidence.pools = [matchedExistingBoardPool];
    } else if (isEmptyOrNewAnalysis && mentionedToken) {
      await runner.searchCoinGeckoPools({
        query: mentionedToken,
        preset: isRwaTokenSymbol(mentionedToken) ? "rwa" : "top-solana",
      });
    } else if (currentPoolMeta) {
      runner.evidence.primaryPool = currentPoolMeta;
      runner.evidence.pools = [currentPoolMeta];
    } else {
      await runner.searchCoinGeckoPools({
        query: mentionedToken || "SOL",
        preset: "top-solana",
      });
    }
  }

  const pool = runner.evidence.primaryPool;

  // 2. Branch comparison
  if (isBranchIntent) {
    if (pool && !runner.evidence.volatility) {
      await runner.analyzeOhlcvVolatility90d({
        poolAddress: pool.address,
        spotPrice: pool.priceUsd,
        capitalUsd,
      });
    }
    const isSpotVsLp = /mua thẳng|spot\s+vs|buy\s+vs|jupiter\s+vs|đọ mua/i.test(lower);
    const vol = runner.evidence.volatility;
    const plan: LlmActionPlan = {
      action: "branch",
      reply: isVi
        ? `Đã tách 2 nhánh What-If song song từ dữ liệu thực của ${pool?.baseSymbol ?? "SOL"} (vốn $${capitalUsd.toLocaleString("en-US")}${vol ? `, biến động 90d σ=${vol.sigmaAnnualPct}%/năm` : ""}).`
        : `Forked 2 parallel What-If branches using live ${pool?.baseSymbol ?? "SOL"} telemetry ($${capitalUsd.toLocaleString("en-US")}${vol ? `, 90d σ=${vol.sigmaAnnualPct}%/yr` : ""}).`,
      newNodes: isSpotVsLp
        ? [
            {
              kind: "jupiter-routing",
              title: "Spot Buy via Jupiter",
              branchLabel: "Branch A · Spot Buy",
              edgeLabel: "Spot Buy",
              agentReasoning: `Spot route audit for ${formatUsdCompact(capitalUsd)}`,
              params: { capitalUsd },
            },
            {
              kind: "stress-hedge",
              title: "Spot Crash Shield",
              branchLabel: "Branch A · Spot Buy",
              edgeLabel: "Shock",
              agentReasoning: `Stress ${overrides.shockPct ?? -25}% SOL · 30% Hedge`,
              params: { capitalUsd, shockPct: overrides.shockPct ?? -25, hedgeShiftPct: 30 },
            },
            {
              kind: "clmm-monte-carlo",
              title: "CLMM LP Position",
              branchLabel: "Branch B · CLMM LP",
              edgeLabel: "CLMM LP",
              agentReasoning: vol
                ? `90d σ ${vol.sigmaAnnualPct}% → [${vol.suggestedRangeMinPct}%, +${vol.suggestedRangeMaxPct}%]`
                : `CLMM range [-15%, +20%]`,
              params: {
                capitalUsd,
                rangeMinPct: vol?.suggestedRangeMinPct ?? -15,
                rangeMaxPct: vol?.suggestedRangeMaxPct ?? 20,
              },
            },
            {
              kind: "stress-hedge",
              title: "LP Shockwave Shield",
              branchLabel: "Branch B · CLMM LP",
              edgeLabel: "Shock",
              agentReasoning: `Stress ${overrides.shockPct ?? -25}% SOL · 20% Hedge`,
              params: { capitalUsd, shockPct: overrides.shockPct ?? -25, hedgeShiftPct: 20 },
            },
          ]
        : [
            {
              kind: "clmm-monte-carlo",
              title: "Tight CLMM Range",
              branchLabel: "Branch A · Tight LP",
              edgeLabel: "Tight -8/+10%",
              agentReasoning: "Tight range: higher APR, higher barrier touch",
              params: { capitalUsd, rangeMinPct: -8, rangeMaxPct: 10 },
            },
            {
              kind: "stress-hedge",
              title: "Tight LP Shockwave",
              branchLabel: "Branch A · Tight LP",
              edgeLabel: "Shock",
              params: { capitalUsd, rangeMinPct: -8, rangeMaxPct: 10, hedgeShiftPct: 20 },
            },
            {
              kind: "clmm-monte-carlo",
              title: "Wide CLMM Range",
              branchLabel: "Branch B · Wide LP",
              edgeLabel: "Wide -25/+35%",
              agentReasoning: "Wide range: higher 30d survival probability",
              params: { capitalUsd, rangeMinPct: -25, rangeMaxPct: 35 },
            },
            {
              kind: "stress-hedge",
              title: "Wide LP Shockwave",
              branchLabel: "Branch B · Wide LP",
              edgeLabel: "Shock",
              params: { capitalUsd, rangeMinPct: -25, rangeMaxPct: 35, hedgeShiftPct: 35 },
            },
          ],
    };

    return materializeActionPlan({
      plan,
      currentGraph,
      activePoolAddress,
      evidence: runner.evidence,
      prompt,
      overrides,
      plannerSource: "local",
      toolTrace: runner.trace,
    });
  }

  // 3. Tail-Chaining follow-up on non-empty board
  if (!isEmptyOrNewAnalysis && currentGraph.nodes.length > 0) {
    const isPureCapitalOnly =
      Object.keys(overrides).length > 0 &&
      /^(đổi|tăng|giảm|chỉnh|set|change|update)\s+(vốn|capital|size)/i.test(lower.trim());

    if (isPureCapitalOnly) {
      return materializeActionPlan({
        plan: {
          action: "mutate_params",
          reply: isVi
            ? `Đã cập nhật vốn đầu tư toàn bộ chuỗi lên $${capitalUsd.toLocaleString("en-US")}.`
            : `Updated capital across the active chain to $${capitalUsd.toLocaleString("en-US")}.`,
          newNodes: [],
          paramUpdates: overrides,
        },
        currentGraph,
        activePoolAddress,
        evidence: runner.evidence,
        prompt,
        overrides,
        plannerSource: "local",
        toolTrace: runner.trace,
      });
    }

    const bespokeGenUi = detectBespokeGenUiFallback(prompt, pool);
    if (bespokeGenUi) {
      if (pool && !runner.evidence.volatility) {
        await runner.analyzeOhlcvVolatility90d({
          poolAddress: pool.address,
          spotPrice: pool.priceUsd,
          capitalUsd,
        });
      }
      const marketCtx = buildEvidenceMarketContext(runner.evidence, pool);
      const evaluated = evaluateGenUiApp(bespokeGenUi.spec, undefined, marketCtx);
      const pillSummary = evaluated.primaryPill
        ? `${evaluated.primaryPill.label}: ${evaluated.primaryPill.value}`
        : bespokeGenUi.spec.badge;
      const genUiPlan: LlmActionPlan = {
        action: "tail_chain",
        reply: isVi
          ? `Đã tổng hợp AI Micro-App "${bespokeGenUi.title}" nối vào đuôi sơ đồ từ dữ liệu thực của ${pool?.baseSymbol ?? "SOL"} (${pillSummary}). Bạn có thể kéo các thanh trượt trực tiếp hoặc bấm Mở rộng để xem đầy đủ bảng kịch bản và biểu đồ.`
          : `Synthesized dynamic AI Micro-App "${bespokeGenUi.title}" tail-chained onto ${pool?.baseSymbol ?? "SOL"} (${pillSummary}). Adjust controls inline or expand for the full stress matrix & chart.`,
        newNodes: [
          {
            kind: "genui-app",
            title: bespokeGenUi.title,
            edgeLabel: bespokeGenUi.edgeLabel,
            agentReasoning: `AI Micro-App: ${pillSummary}`,
            poolAddress: pool?.address || currentRootAddress,
            params: { capitalUsd },
            genUiApp: bespokeGenUi.spec,
          },
        ],
      };

      return materializeActionPlan({
        plan: genUiPlan,
        currentGraph,
        activePoolAddress,
        evidence: runner.evidence,
        prompt,
        overrides,
        plannerSource: "local",
        toolTrace: runner.trace,
      });
    }

    const promptCalc = detectCustomCalcFromPrompt(prompt, pool);
    if (promptCalc) {
      if (pool && !runner.evidence.volatility) {
        await runner.analyzeOhlcvVolatility90d({
          poolAddress: pool.address,
          spotPrice: pool.priceUsd,
          capitalUsd,
        });
      }
      const solved = evaluateCustomCalc(promptCalc, pool);
      const calcTitle = customCalcTitleForMode(promptCalc.mode);
      const calcPlan: LlmActionPlan = {
        action: "tail_chain",
        reply: isVi
          ? `Đã tạo máy tính chuyên biệt ${calcTitle} nối vào đuôi sơ đồ dựa trên dữ liệu thực của ${pool?.baseSymbol ?? "SOL"}: ${solved.primaryPill} (${solved.detailLine}). Bạn có thể kéo các thanh trượt trực tiếp trên thẻ để thử các mục tiêu khác.`
          : `Spawned bespoke ${calcTitle} onto your board using live ${pool?.baseSymbol ?? "SOL"} yield data: ${solved.primaryPill} (${solved.detailLine}). Drag the sliders on the card to re-solve instantly.`,
        newNodes: [
          {
            kind: "custom-calc",
            title: calcTitle,
            edgeLabel:
              promptCalc.mode === "goal-seek-lp"
                ? "Goal-Seek"
                : promptCalc.mode === "bag-recovery"
                  ? "Recovery"
                  : "Spread Arb",
            agentReasoning: `Bespoke Solver: ${solved.primaryPill}`,
            poolAddress: pool?.address || currentRootAddress,
            params: { capitalUsd },
            customCalc: promptCalc,
          },
        ],
      };

      return materializeActionPlan({
        plan: calcPlan,
        currentGraph,
        activePoolAddress,
        evidence: runner.evidence,
        prompt,
        overrides,
        plannerSource: "local",
        toolTrace: runner.trace,
      });
    }

    const followKind = inferFollowUpNodeKind(lower);
    if (pool) {
      if (followKind === "safety-xray" && !runner.evidence.risk) {
        await runner.inspectTokenAndOnChainRisk({
          mint: pool.baseMint,
          poolAddress: pool.address,
          symbol: pool.baseSymbol,
        });
      } else if (followKind === "jupiter-routing" && !runner.evidence.jupiter) {
        await runner.checkJupiterExecution({
          outputMint: pool.baseMint,
          amountUsd: capitalUsd,
          poolReserveUsd: pool.reserveUsd,
          feeBps: pool.feeTierBps,
        });
      } else if (!runner.evidence.volatility) {
        await runner.analyzeOhlcvVolatility90d({
          poolAddress: pool.address,
          spotPrice: pool.priceUsd,
          capitalUsd,
        });
      }
    }

    const vol = runner.evidence.volatility;
    const nodeTitle =
      followKind === "clmm-monte-carlo"
        ? "30d CLMM Barrier Lab"
        : NODE_KIND_META[followKind].defaultTitle;

    const tailPlan: LlmActionPlan = {
      action: "tail_chain",
      reply: isVi
        ? `Đã đọc dữ liệu thực từ CoinGecko Pro${vol ? ` (σ 90d = ${vol.sigmaAnnualPct}%/năm, VaR95 = ${vol.var95Pct}%)` : ""} và nối thêm bảng ${nodeTitle} vào đuôi sơ đồ hiện tại.`
        : `Inspected live CoinGecko Pro data${vol ? ` (90d σ = ${vol.sigmaAnnualPct}%/yr, VaR95 = ${vol.var95Pct}%)` : ""} and tail-chained ${nodeTitle} onto your current board.`,
      newNodes: [
        {
          kind: followKind,
          title: nodeTitle,
          edgeLabel:
            followKind === "stress-hedge"
              ? `Shock ${overrides.shockPct ?? -25}%`
              : NODE_KIND_META[followKind].shortLabel,
          poolAddress: pool?.address || currentRootAddress,
          params: {
            capitalUsd,
            ...(vol
              ? {
                  rangeMinPct: overrides.rangeMinPct ?? vol.suggestedRangeMinPct,
                  rangeMaxPct: overrides.rangeMaxPct ?? vol.suggestedRangeMaxPct,
                }
              : {}),
            ...(overrides.shockPct !== undefined ? { shockPct: overrides.shockPct } : {}),
            ...(overrides.hedgeShiftPct !== undefined
              ? { hedgeShiftPct: overrides.hedgeShiftPct }
              : {}),
            horizonDays: overrides.horizonDays ?? 30,
          },
        },
      ],
    };

    return materializeActionPlan({
      plan: tailPlan,
      currentGraph,
      activePoolAddress,
      evidence: runner.evidence,
      prompt,
      overrides,
      plannerSource: "local",
      toolTrace: runner.trace,
    });
  }

  // 4. Data-First Empty-Board / New Token Analysis: ALWAYS run all 3 live audits in parallel!
  if (pool) {
    await Promise.all([
      runner.evidence.risk
        ? Promise.resolve(null)
        : runner.inspectTokenAndOnChainRisk({
            mint: pool.baseMint,
            poolAddress: pool.address,
            symbol: pool.baseSymbol,
          }),
      runner.evidence.jupiter
        ? Promise.resolve(null)
        : runner.checkJupiterExecution({
            outputMint: pool.baseMint,
            amountUsd: capitalUsd,
            poolReserveUsd: pool.reserveUsd,
            feeBps: pool.feeTierBps,
          }),
      runner.evidence.volatility
        ? Promise.resolve(null)
        : runner.analyzeOhlcvVolatility90d({
            poolAddress: pool.address,
            spotPrice: pool.priceUsd,
            capitalUsd,
          }),
    ]);
  }

  const risk = runner.evidence.risk;
  const jup = runner.evidence.jupiter;
  const vol = runner.evidence.volatility;
  const sym = pool?.baseSymbol || mentionedToken || "SOL";

  const emptyBespokeGenUi = detectBespokeGenUiFallback(prompt, pool);
  if (emptyBespokeGenUi) {
    const marketCtx = buildEvidenceMarketContext(runner.evidence, pool);
    const evaluated = evaluateGenUiApp(emptyBespokeGenUi.spec, undefined, marketCtx);
    const pillSummary = evaluated.primaryPill
      ? `${evaluated.primaryPill.label}: ${evaluated.primaryPill.value}`
      : emptyBespokeGenUi.spec.badge;
    return materializeActionPlan({
      plan: {
        action: "replace",
        reply: isVi
          ? `Đã đọc dữ liệu thực của ${sym} (TVL ${formatUsdCompact(pool?.reserveUsd ?? 0)}, giá $${pool?.priceUsd.toLocaleString("en-US") ?? "0"}) và tổng hợp AI Micro-App "${emptyBespokeGenUi.title}" (${pillSummary}) với ${emptyBespokeGenUi.spec.inputs.length} thanh trượt, bảng kịch bản và biểu đồ trực quan.`
          : `Inspected live ${sym} pool data (TVL ${formatUsdCompact(pool?.reserveUsd ?? 0)}) and synthesized dynamic AI Micro-App "${emptyBespokeGenUi.title}" (${pillSummary}) with ${emptyBespokeGenUi.spec.inputs.length} interactive controls, stress matrix & chart.`,
        newNodes: [
          {
            kind: "pool-root",
            title: `${sym}/${pool?.quoteSymbol ?? "USDC"} Chart`,
            agentReasoning: `Live CoinGecko: TVL ${formatUsdCompact(pool?.reserveUsd ?? 0)}`,
            poolAddress: pool?.address,
            params: { capitalUsd },
          },
          {
            kind: "genui-app",
            title: emptyBespokeGenUi.title,
            edgeLabel: emptyBespokeGenUi.edgeLabel,
            agentReasoning: `AI Micro-App: ${pillSummary}`,
            poolAddress: pool?.address,
            params: { capitalUsd },
            genUiApp: emptyBespokeGenUi.spec,
          },
        ],
      },
      currentGraph,
      activePoolAddress,
      evidence: runner.evidence,
      prompt,
      overrides,
      plannerSource: "local",
      toolTrace: runner.trace,
    });
  }

  const emptyPromptCalc = detectCustomCalcFromPrompt(prompt, pool);
  if (emptyPromptCalc) {
    const solved = evaluateCustomCalc(emptyPromptCalc, pool);
    const calcTitle = customCalcTitleForMode(emptyPromptCalc.mode);
    return materializeActionPlan({
      plan: {
        action: "replace",
        reply: isVi
          ? `Đã dựng Chart Card ${sym} và máy tính chuyên biệt ${calcTitle}: ${solved.primaryPill} (${solved.detailLine}).`
          : `Spawned ${sym} Chart Card and bespoke ${calcTitle}: ${solved.primaryPill} (${solved.detailLine}).`,
        newNodes: [
          {
            kind: "pool-root",
            title: `${sym}/${pool?.quoteSymbol ?? "USDC"} Chart`,
            agentReasoning: `Live CoinGecko: TVL ${formatUsdCompact(pool?.reserveUsd ?? 0)}`,
            poolAddress: pool?.address,
            params: { capitalUsd },
          },
          {
            kind: "custom-calc",
            title: calcTitle,
            edgeLabel:
              emptyPromptCalc.mode === "goal-seek-lp"
                ? "Goal-Seek"
                : emptyPromptCalc.mode === "bag-recovery"
                  ? "Recovery"
                  : "Spread Arb",
            agentReasoning: `Bespoke Solver: ${solved.primaryPill}`,
            poolAddress: pool?.address,
            params: { capitalUsd },
            customCalc: emptyPromptCalc,
          },
        ],
      },
      currentGraph,
      activePoolAddress,
      evidence: runner.evidence,
      prompt,
      overrides,
      plannerSource: "local",
      toolTrace: runner.trace,
    });
  }

  const emptyFollowKind = inferFollowUpNodeKind(lower);
  if (emptyFollowKind === "whale-catalyst" || emptyFollowKind === "multi-compare") {
    const isWhale = emptyFollowKind === "whale-catalyst";
    const nodeTitle = isWhale
      ? `Cá voi & Nến đột biến · ${sym}`
      : NODE_KIND_META["multi-compare"].defaultTitle;
    return materializeActionPlan({
      plan: {
        action: "replace",
        reply: isWhale
          ? isVi
            ? `Đã mở bảng phân tích đa nguồn Cá voi & Nến đột biến cho ${sym} (Top 3 ví gom ròng + mốc nến đột biến 15m + nguồn kiểm chứng trực tiếp).`
            : `Opened Cross-Tab Whale & Spike Radar for ${sym} (Top-3 net-accumulating whales + 15m candle spikes + verifiable source links).`
          : isVi
            ? `Đã mở bảng So sánh trực tiếp đa token Solana (3 biểu đồ nến chạy thực, RSI-14, Vol/TVL, Top-10 Holders và nguồn kiểm chứng).`
            : `Opened Multi-Token Live Comparison Grid (3 live mini charts, RSI-14, Vol/TVL, Top-10 Holders & source provenance).`,
        newNodes: [
          {
            kind: "pool-root",
            title: `${sym}/${pool?.quoteSymbol ?? "USDC"} Chart`,
            agentReasoning: `Live CoinGecko: TVL ${formatUsdCompact(pool?.reserveUsd ?? 0)}`,
            poolAddress: pool?.address,
            params: { capitalUsd },
          },
          {
            kind: emptyFollowKind,
            title: nodeTitle,
            edgeLabel: NODE_KIND_META[emptyFollowKind].shortLabel,
            poolAddress: pool?.address,
            params: { capitalUsd },
          },
        ],
      },
      currentGraph,
      activePoolAddress,
      evidence: runner.evidence,
      prompt,
      overrides,
      plannerSource: "local",
      toolTrace: runner.trace,
    });
  }

  const isToken2022OrRwa =
    risk?.onChain.tokenProgram === "token-2022" ||
    Boolean(risk?.onChain.permanentDelegate) ||
    Boolean(risk?.onChain.transferFeeBps && risk.onChain.transferFeeBps > 0) ||
    isRwaTokenSymbol(sym, risk?.coingecko.categories);

  const isThinOrHighSlippage =
    (jup?.quote.jupiterPriceImpactPct ?? 0) >= 0.5 ||
    (jup?.quote.singlePoolImpactPct ?? 0) >= 1.0 ||
    (pool?.reserveUsd ?? 0) < 1_000_000 ||
    (risk?.coingecko.anomalousTradesCount ?? 0) > 0 ||
    (risk?.unified.riskScore ?? 100) < 70 ||
    (vol?.sigmaAnnualPct ?? 0) > 120;

  let plan: LlmActionPlan;

  if (isToken2022OrRwa) {
    // Archetype 2: Token-2022 / High Concentration / RWA
    const delegateNote = risk?.onChain.permanentDelegate
      ? "Token-2022 PermanentDelegate ACTIVE"
      : `Token-2022 · Risk ${risk?.unified.riskScore ?? 50}/100`;
    const top10Note =
      risk?.effectiveTop10Pct !== null && risk?.effectiveTop10Pct !== undefined
        ? ` · Top-10 ${risk.effectiveTop10Pct.toFixed(1)}%`
        : "";
    plan = {
      action: "replace",
      suggestedPreset: "rwa",
      reply: isVi
        ? `Phát hiện dữ liệu thực của ${sym}: ${delegateNote}${top10Note} (TVL ${formatUsdCompact(pool?.reserveUsd ?? 0)}). Agent tự động dựng chuỗi Safety X-Ray → RWA Basket để kiểm soát rủi ro lưu ký và phân bổ phòng thủ cùng PAXG/USDC.`
        : `Live inspection of ${sym} detected ${delegateNote}${top10Note} (TVL ${formatUsdCompact(pool?.reserveUsd ?? 0)}). Spawned Safety X-Ray → RWA Basket to audit custody risk and diversify with PAXG/USDC.`,
      newNodes: [
        {
          kind: "pool-root",
          title: `${sym} Pool Anchor`,
          agentReasoning: `Live CoinGecko: TVL ${formatUsdCompact(pool?.reserveUsd ?? 0)} · ${risk?.onChain.tokenProgram ?? "Token-2022"}`,
          poolAddress: pool?.address,
          params: { capitalUsd },
        },
        {
          kind: "safety-xray",
          title: `${sym} Token-2022 X-Ray`,
          edgeLabel: "Bytecode Audit",
          agentReasoning: `Auto-spawned: ${delegateNote}${top10Note}`,
          poolAddress: pool?.address,
          params: { capitalUsd },
        },
        {
          kind: "rwa-basket",
          title: `${sym} + PAXG RWA Basket`,
          edgeLabel: "90d Basket",
          agentReasoning: `Auto-spawned: RWA hedge 30% PAXG / 20% USDC`,
          poolAddress: pool?.address,
          params: { capitalUsd, goldWeightPct: 30, usdcWeightPct: 20 },
        },
      ],
    };
  } else if (isThinOrHighSlippage) {
    // Archetype 3: Thin Pool / High Slippage / Volatile Meme
    const jupPct = jup?.quote.jupiterPriceImpactPct ?? 0;
    const poolPct = jup?.quote.singlePoolImpactPct ?? 0;
    const splits = jup?.recommendedSplits ?? 1;
    plan = {
      action: "replace",
      suggestedPreset: "meme",
      filterQuery: sym,
      reply: isVi
        ? `Cảnh báo thanh khoản mỏng / biến động mạnh trên ${sym}: TVL ${formatUsdCompact(pool?.reserveUsd ?? 0)}, trượt giá lệnh $${capitalUsd.toLocaleString("en-US")} ước tính ${jupPct.toFixed(2)}% qua Jupiter (${poolPct.toFixed(2)}% single-pool${splits > 1 ? `, nên chia ${splits} lệnh` : ""}). Agent ưu tiên dựng Safety X-Ray → Jupiter Route.`
        : `Thin liquidity / elevated risk detected on ${sym}: TVL ${formatUsdCompact(pool?.reserveUsd ?? 0)}, $${capitalUsd.toLocaleString("en-US")} impact ${jupPct.toFixed(2)}% via Jupiter (${poolPct.toFixed(2)}% single-pool${splits > 1 ? `, split ${splits}x` : ""}). Spawned Safety X-Ray → Jupiter Route.`,
      newNodes: [
        {
          kind: "pool-root",
          title: `${sym} Pool Anchor`,
          agentReasoning: `Live CoinGecko: TVL ${formatUsdCompact(pool?.reserveUsd ?? 0)} · Health ${pool?.healthScore ?? 45}/100`,
          poolAddress: pool?.address,
          params: { capitalUsd },
        },
        {
          kind: "safety-xray",
          title: `${sym} Safety & Whale X-Ray`,
          edgeLabel: "Risk X-Ray",
          agentReasoning: `Auto-spawned: Risk ${risk?.unified.riskScore ?? 55}/100 · TVL ${formatUsdCompact(pool?.reserveUsd ?? 0)}`,
          poolAddress: pool?.address,
          params: { capitalUsd },
        },
        {
          kind: "jupiter-routing",
          title: `Jupiter Route (${formatUsdCompact(capitalUsd)})`,
          edgeLabel: `Impact ${jupPct.toFixed(2)}%`,
          agentReasoning: `Auto-spawned: Slippage ${jupPct.toFixed(2)}% (pool ${poolPct.toFixed(2)}%)${splits > 1 ? ` · Split ${splits}x` : ""}`,
          poolAddress: pool?.address,
          params: { capitalUsd },
        },
      ],
    };
  } else {
    // Archetype 1: Clean Deep-Liquidity Major (e.g. SOL/USDC) -> Skip noisy safety & slippage!
    const minPct = vol?.suggestedRangeMinPct ?? -16;
    const maxPct = vol?.suggestedRangeMaxPct ?? 22;
    const jupPct = jup?.quote.jupiterPriceImpactPct ?? 0.04;
    plan = {
      action: "replace",
      suggestedPreset: "top-solana",
      reply: isVi
        ? `${sym}/${pool?.quoteSymbol ?? "USDC"} có thanh khoản sâu (${formatUsdCompact(pool?.reserveUsd ?? 0)}), SPL chuẩn sạch (Risk ${risk?.unified.riskScore ?? 88}/100) và trượt giá Jupiter chỉ ${jupPct.toFixed(2)}% cho $${capitalUsd.toLocaleString("en-US")}. Agent bỏ qua các bảng cảnh báo thừa và mở thẳng CLMM Monte Carlo hiệu chỉnh theo biến động 90 ngày (σ=${vol?.sigmaAnnualPct ?? 72}%/năm, khung [${minPct}%, +${maxPct}%]).`
        : `${sym}/${pool?.quoteSymbol ?? "USDC"} has deep liquidity (${formatUsdCompact(pool?.reserveUsd ?? 0)}), clean SPL bytecode (Risk ${risk?.unified.riskScore ?? 88}/100), and negligible ${jupPct.toFixed(2)}% Jupiter impact on $${capitalUsd.toLocaleString("en-US")}. Skipped noisy safety/slippage alerts and spawned a 90d-vol calibrated CLMM Monte Carlo Lab ([${minPct}%, +${maxPct}%]).`,
      newNodes: [
        {
          kind: "pool-root",
          title: `${sym}/${pool?.quoteSymbol ?? "USDC"} Anchor`,
          agentReasoning: `Clean SPL · TVL ${formatUsdCompact(pool?.reserveUsd ?? 0)} · Impact ${jupPct.toFixed(2)}%`,
          poolAddress: pool?.address,
          params: { capitalUsd, rangeMinPct: minPct, rangeMaxPct: maxPct },
        },
        {
          kind: "clmm-monte-carlo",
          title: `${sym} CLMM Monte Carlo Lab`,
          edgeLabel: `${minPct}%/+${maxPct}% LP`,
          agentReasoning: `Auto-spawned: Clean deep major · 90d σ ${vol?.sigmaAnnualPct ?? 72}% → [${minPct}%, +${maxPct}%]`,
          poolAddress: pool?.address,
          params: { capitalUsd, rangeMinPct: minPct, rangeMaxPct: maxPct, horizonDays: 30 },
        },
      ],
    };
  }

  return materializeActionPlan({
    plan,
    currentGraph,
    activePoolAddress,
    evidence: runner.evidence,
    prompt,
    overrides,
    plannerSource: "local",
    toolTrace: runner.trace,
  });
}

// ============================================================================
// DEEPSEEK V4.1 FLASH TOOL-CALLING REACT LOOP
// ============================================================================

interface OpenAiToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: OpenAiToolCall[];
  tool_call_id?: string;
}

function extractJsonObject(raw: string): unknown | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const fenced = trimmed.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  try {
    return JSON.parse(fenced);
  } catch {
    // Locate outermost balanced JSON object
    const firstBrace = fenced.indexOf("{");
    const lastBrace = fenced.lastIndexOf("}");
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        return JSON.parse(fenced.slice(firstBrace, lastBrace + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

async function callDeepSeekCompletion(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  isThinkingDisabled: boolean;
  messages: ChatMessage[];
  includeTools: boolean;
  forceJsonFormat?: boolean;
}): Promise<{
  content: string | null;
  toolCalls: OpenAiToolCall[];
} | null> {
  const {
    baseUrl,
    apiKey,
    model,
    isThinkingDisabled,
    messages,
    includeTools,
    forceJsonFormat,
  } = params;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 28_000);

  try {
    const payload: Record<string, unknown> = {
      model,
      temperature: 0.15,
      messages,
      ...(includeTools ? { tools: AGENT_TOOLS, tool_choice: "auto" } : {}),
      ...(forceJsonFormat ? { response_format: { type: "json_object" } } : {}),
      ...(isThinkingDisabled ? { thinking: { type: "disabled" } } : {}),
    };

    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    if (!res.ok) return null;
    const json = (await res.json()) as {
      choices?: Array<{
        message?: {
          content?: string | null;
          tool_calls?: OpenAiToolCall[];
        };
      }>;
    };

    const msg = json?.choices?.[0]?.message;
    if (!msg) return null;

    return {
      content: typeof msg.content === "string" ? msg.content : null,
      toolCalls: Array.isArray(msg.tool_calls) ? msg.tool_calls : [],
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function executeToolCall(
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
            args.preset === "top-solana" ||
            args.preset === "rwa" ||
            args.preset === "meme"
              ? args.preset
              : undefined,
        });

      case "inspect_token_and_onchain_risk":
        return await runner.inspectTokenAndOnChainRisk({
          mint: String(args.mint || runner.evidence.primaryPool?.baseMint || ""),
          poolAddress: String(
            args.poolAddress || runner.evidence.primaryPool?.address || ""
          ),
          symbol: typeof args.symbol === "string" ? args.symbol : undefined,
        });

      case "check_jupiter_execution":
        return await runner.checkJupiterExecution({
          outputMint: String(
            args.outputMint || runner.evidence.primaryPool?.baseMint || ""
          ),
          amountUsd: Number(args.amountUsd || 5000),
          poolReserveUsd: Number(
            args.poolReserveUsd || runner.evidence.primaryPool?.reserveUsd || 250_000
          ),
          feeBps:
            args.feeBps !== undefined ? Number(args.feeBps) : undefined,
        });

      case "analyze_ohlcv_volatility_90d":
        return await runner.analyzeOhlcvVolatility90d({
          poolAddress: String(
            args.poolAddress || runner.evidence.primaryPool?.address || ""
          ),
          spotPrice: Number(
            args.spotPrice || runner.evidence.primaryPool?.priceUsd || 100
          ),
          capitalUsd:
            args.capitalUsd !== undefined ? Number(args.capitalUsd) : undefined,
        });

      default:
        return { error: `Unknown tool: ${tc.function.name}` };
    }
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : "Tool execution failed",
    };
  }
}

export async function runAgentGenUi(
  req: AgentGenUiRequest
): Promise<AgentGenUiResponse> {
  const { prompt, currentGraph, activePoolAddress, conversationHistory = [], onTrace } = req;
  const runner = new AgentToolRunner(onTrace);
  const overrides = extractParamOverrides(prompt);

  const apiKey = process.env.LLM_API_KEY?.trim();
  const baseUrl = (
    process.env.LLM_BASE_URL?.trim() || "https://api.deepseek.com/v1"
  ).replace(/\/+$/, "");
  const model = process.env.LLM_MODEL?.trim() || "deepseek-flash";
  const isThinkingDisabled =
    process.env.LLM_THINKING?.toLowerCase() === "disabled" ||
    baseUrl.includes("deepseek.com");

  // Resolve active pool & all mounted pool-root cards for multi-coin whiteboard context
  const effectivePoolAddr =
    activePoolAddress ||
    currentGraph.nodes.find((n) => n.poolAddress)?.poolAddress ||
    "";
  const uniqueBoardPoolAddrs = Array.from(
    new Set(
      [
        effectivePoolAddr,
        ...currentGraph.nodes
          .filter((n) => n.kind === "pool-root" && n.poolAddress)
          .map((n) => n.poolAddress),
      ].filter(Boolean)
    )
  );
  const resolvedBoardPools = (
    await Promise.all(uniqueBoardPoolAddrs.map((addr) => resolvePoolByAddress(addr)))
  ).filter((p): p is SolanaPool => p !== null);

  const activePoolMeta =
    resolvedBoardPools.find((p) => p.address === effectivePoolAddr) ??
    resolvedBoardPools[0] ??
    null;

  if (!apiKey) {
    return runDataFirstLocalFallback({
      prompt,
      currentGraph,
      activePoolAddress: effectivePoolAddr,
      runner,
      overrides,
    });
  }

  const tailLeaf = getTailLeafNode(currentGraph, effectivePoolAddr);
  const boardSummary = {
    isEmpty: currentGraph.nodes.length === 0,
    nodeCount: currentGraph.nodes.length,
    tailLeafId: tailLeaf?.id ?? null,
    nodes: currentGraph.nodes.map((n) => ({
      id: n.id,
      kind: n.kind,
      title: n.title,
      poolAddress: n.poolAddress,
      params: n.params,
    })),
    activePool: activePoolMeta
      ? {
          address: activePoolMeta.address,
          name: activePoolMeta.name,
          baseSymbol: activePoolMeta.baseSymbol,
          quoteSymbol: activePoolMeta.quoteSymbol,
          baseMint: activePoolMeta.baseMint,
          priceUsd: activePoolMeta.priceUsd,
          reserveUsd: Math.round(activePoolMeta.reserveUsd),
          feeTierBps: activePoolMeta.feeTierBps,
        }
      : effectivePoolAddr
        ? { address: effectivePoolAddr }
        : null,
    mountedPools: resolvedBoardPools.map((p) => ({
      address: p.address,
      baseSymbol: p.baseSymbol,
      quoteSymbol: p.quoteSymbol,
      baseMint: p.baseMint,
      priceUsd: p.priceUsd,
      reserveUsd: Math.round(p.reserveUsd),
      feeTierBps: p.feeTierBps,
    })),
    activeGenUiApps: currentGraph.nodes
      .filter(
        (n): n is WhiteboardNodeItem & { genUiApp: GenUiAppSpec } =>
          n.kind === "genui-app" && Boolean(n.genUiApp)
      )
      .slice(-2)
      .map((n) => ({
        id: n.id,
        title: n.title,
        poolAddress: n.poolAddress,
        spec: n.genUiApp,
      })),
  };

  const systemPrompt = `You are DaNeon's Data-First Agentic Generative UI Planner & Dynamic Micro-App Builder for Solana DeFi & Quantitative Finance.
You MUST read REAL live market/on-chain data using your tools BEFORE deciding which whiteboard nodes to spawn. NEVER invent prices, TVL, risk scores, Token-2022 flags, or slippage!

AVAILABLE NODE KINDS (STRICT enum):
- "pool-root": Compact Live Mini-Chart Window Card with expand button (always first node on a new board)
- "safety-xray": Solana RPC Token-2022 bytecode (PermanentDelegate, TransferFee, Mint/Freeze auth), Top-10 holders & CoinGecko whale tape
- "jupiter-routing": Live Jupiter multi-hop quote vs single-pool AMM slippage & split clips
- "clmm-monte-carlo": 1,000-path Block Bootstrap Monte Carlo CLMM LP range, barrier touch & IL lab
- "rwa-basket": 90d multi-asset RWA (NVDAx/PAXG Gold/USDC) backtest, VaR/CVaR 95% & Pearson correlation
- "stress-hedge": SOL crash domino shockwave & PAXG/USDC hedge shield
- "whale-catalyst": Cross-Tab Intelligence (1280×680) — 48×15m live candlestick chart with Spike #1/#2/#3 pins, Top-3 net-accumulating whale wallets from real trade tape (with Solscan inspect), and synchronized verifiable catalyst timeline (X Live / CoinGecko / GT). Optional whaleConfig: { symbol?, poolAddress?, mint? }.
- "multi-compare": Instant 3-Chart Live Comparison Grid (1280×680) — side-by-side live ticking mini candlestick charts + sortable comparison matrix (Volume, TVL, Vol/TVL, RSI-14, Top-10 Holders, Token-2022/SPL & source provenance). Optional compareConfig: { symbols?: string[], preset?: "ai-meme" | "rwa" | "top", title?: string }.
- "genui-app": TRUE DYNAMIC GENERATIVE UI MICRO-APP — you synthesize a custom interactive calculator, safe formula engine, alerts, gauges, scenario stress tables & Recharts payoff curves tailored 100% to the user's bespoke scenario!
- "custom-calc": Legacy 3-slider solver (only if strictly matching simple goal-seek-lp / bag-recovery / rwa-weekend-arb; prefer "genui-app" for richer multi-constraint custom modeling!)

WHEN TO EMIT "genui-app" vs "multi-compare" / "whale-catalyst" vs STANDARD CARDS:
- Use kind="multi-compare" (with compareConfig: { symbols?: [...], preset?: "ai-meme" | "rwa" | "top", title?: "..." }) whenever the user asks to compare volume, holders, RSI-14, charts, or live metrics across 2–4 Solana tokens or top AI memecoins / RWA tokens (can be paired alongside "genui-app" if they also request custom modeling!).
- Use kind="whale-catalyst" (with whaleConfig: { symbol?, poolAddress?, mint? }) whenever the user asks which whale wallets are accumulating during candle spikes, or wants synchronized on-chain whale buying flow + verifiable catalyst timeline (can also be paired with "genui-app"!).
- ALWAYS use kind="genui-app" whenever the user asks ANY bespoke, multi-constraint, scenario-specific, or custom financial modeling question beyond a standard single-focus audit:
  1) Borrowing/leverage + LP yield + living expenses + liquidation price (e.g. Kamino/Marginfi borrow USDC against SOL, monthly withdrawal, VND conversion, 90d net PnL & liquidation alert)
  2) Multi-tranche DCA dip ladders (e.g. split $5,000 across 4 dip buy orders -5%/-10%/-15%/-20%, avg entry, recovery upside)
  3) Take-Profit / exit ladders (TP1/TP2/TP3 + moonbag)
  4) Custom goal-seeking, tax/slippage/fee deduction, breakeven/bag-recovery, custom PnL payoff tables or curves
  5) Connected Solana wallet portfolio stress-tests & yield/hedge allocation (when user submits real wallet balances -> build a Portfolio Stress & Yield Allocation Micro-App using their exact SOL & token balances, LP yield allocation, USDC/PAXG hedge shield, USD/VND scenario table, and drawdown chart!)
  6) Follow-up modifications to an existing Micro-App ("thêm thanh trượt...", "thêm cột...", "đổi sang VND...", "update micro-app...") -> use action="update_genui" with targetNodeId pointing to currentBoard.activeGenUiApps[i].id, returning the COMPLETE evolved genUiApp spec!
- Keep using "safety-xray", "jupiter-routing", "clmm-monte-carlo", "rwa-basket", "stress-hedge" for standard single-focus CoinGecko/Solana audits (or chaining them alongside "genui-app"!).

DYNAMIC GENUI MICRO-APP SCHEMA (for kind="genui-app" -> newNodes[i].genUiApp):
Live market variables ALREADY in formula scope:
  spotPrice, price, tvl, reserveUsd, vol24h, feeBps, feeRate, baseApr, change24h, fdv, sigmaAnnual, high30d, low30d, usdToVnd (25400).
Allowed formula syntax (NO eval, NO Math.*, NO quotes, NO dots, NO semicolons):
  Operators: + - * / % ^  |  Compare: < <= > >= == !=  |  Logic: && || !  |  Ternary: cond ? a : b
  Functions: min, max, abs, sqrt, pow, round, floor, ceil, log, exp, clamp(x,lo,hi), if(c,a,b), pct(part,total), safeDiv(a,b)
Formats: "usd" | "usd_signed" | "pct" | "pct_signed" | "price" | "number" | "days" | "vnd"
Colors: "sky" | "emerald" | "rose" | "amber" | "violet"
Widgets (use 3-5 widgets: kpi-grid + alert/gauge + scenario-table + chart; 3-5 inputs; 3-6 computed vars; match user's language VI/EN for ALL labels!):
  - kpi-grid: { type:"kpi-grid", title?, items:[{ label, formula, format, positiveWhen?:"gt0"|"lt0"|"neutral", subtitle? }] }
  - alert: { type:"alert", conditionFormula, severity:"danger"|"warning"|"ok"|"info", title, message, metricFormula?, metricFormat? }
  - gauge: { type:"gauge", label, valueFormula, min, max, warnAt?, dangerAt?, invertDanger?, format, caption? }
  - scenario-table: { type:"scenario-table", title, rowVar, rowValues:number[], rowLabel?, rowLabelFormat?, columns:[{ label, formula, format, highlightNegative? }] }
  - chart: { type:"chart", title, chartType:"area"|"line"|"bar", xVar, xMinFormula?, xMaxFormula?, xMin?, xMax?, steps?, xLabel?, xFormat?, yFormat?, referenceXFormula?, referenceXLabel?, zeroLine?, series:[{ key, label, formula, color? }] }
  - breakdown: { type:"breakdown", title, items:[{ label, formula, format, color? }] }
CRITICAL FORMULA RULE FOR TABLES & CHARTS:
  Every computed var runs in order AND automatically re-evaluates inside scenario-table rows (with rowVar bound) and chart points (with xVar bound). If you define a computed var with the SAME key as rowVar/xVar (e.g. { "key": "simPrice", "formula": "spotPrice" }), top-level KPIs use spotPrice with ZERO undefined-variable errors, while the table/chart sweeps simPrice and auto-recomputes all downstream computed vars!
MINI EXAMPLE (genUiApp):
{
  "version": "1.0",
  "badge": "Kamino Borrow + LP",
  "subtitle": "SOL collateral borrow carry, living drawdown & liquidation monitor",
  "inputs": [
    { "key": "solQty", "label": "SOL Collateral", "kind": "slider", "min": 10, "max": 1000, "step": 10, "defaultValue": 100, "unit": "SOL" },
    { "key": "borrowUsd", "label": "USDC Borrowed", "kind": "slider", "min": 500, "max": 50000, "step": 250, "defaultValue": 3000, "unit": "$" },
    { "key": "lpApr", "label": "LP Fee APR", "kind": "slider", "min": 5, "max": 150, "step": 5, "defaultValue": 45, "unit": "%" },
    { "key": "monthlySpendVnd", "label": "Chi tiêu/tháng (M₫)", "kind": "slider", "min": 0, "max": 80, "step": 2, "defaultValue": 15, "unit": "M₫" }
  ],
  "computed": [
    { "key": "simPrice", "formula": "spotPrice" },
    { "key": "collateralUsd", "formula": "solQty * simPrice" },
    { "key": "ltvPct", "formula": "clamp(pct(borrowUsd, max(collateralUsd, 1)), 0, 120)" },
    { "key": "liqPrice", "formula": "safeDiv(borrowUsd, solQty * 0.8)" },
    { "key": "monthlyNetUsd", "formula": "borrowUsd * (lpApr / 100) / 12 - safeDiv(monthlySpendVnd * 1000000, usdToVnd)" }
  ],
  "widgets": [
    { "type": "kpi-grid", "title": "Tóm tắt vị thế", "items": [
      { "label": "Giá thanh lý (80% LTV)", "formula": "liqPrice", "format": "price" },
      { "label": "Dòng tiền ròng/tháng", "formula": "monthlyNetUsd", "format": "usd_signed", "positiveWhen": "gt0" },
      { "label": "LTV hiện tại", "formula": "ltvPct", "format": "pct", "positiveWhen": "lt0" }
    ]},
    { "type": "alert", "conditionFormula": "ltvPct >= 75", "severity": "danger", "title": "Cảnh báo thanh lý", "message": "LTV đã vượt ngưỡng nguy hiểm 75%!", "metricFormula": "ltvPct", "metricFormat": "pct" },
    { "type": "scenario-table", "title": "Ma trận sốc giá SOL", "rowVar": "simPrice", "rowValues": [35, 50, 65, 85, 110], "rowLabel": "Giá SOL", "rowLabelFormat": "price", "columns": [
      { "label": "Tài sản thế chấp", "formula": "collateralUsd", "format": "usd" },
      { "label": "LTV", "formula": "ltvPct", "format": "pct" }
    ]},
    { "type": "chart", "title": "LTV theo giá SOL", "chartType": "area", "xVar": "simPrice", "xMinFormula": "spotPrice * 0.4", "xMaxFormula": "spotPrice * 1.6", "steps": 24, "xFormat": "price", "yFormat": "pct", "referenceXFormula": "liqPrice", "referenceXLabel": "Liq", "series": [
      { "key": "ltv", "label": "LTV %", "formula": "ltvPct", "color": "amber" }
    ]}
  ]
}

MANDATORY DATA-FIRST PROTOCOL:
1. When analyzing a token on an EMPTY board (or switching to a new token):
   - First call search_coingecko_pools({ query: "<SYMBOL>" }).
   - Next, call inspect_token_and_onchain_risk, check_jupiter_execution, AND analyze_ohlcv_volatility_90d IN PARALLEL (for bespoke genui-app requests on an empty board, calling search_coingecko_pools + analyze_ohlcv_volatility_90d is sufficient if risk/slippage is not the focus, or call all 3).
   - THEN decide topology STRICTLY FROM THE TOOL DATA (1–3 focused nodes max, NEVER dump all 6!):
     * BESPOKE SCENARIO (leverage/borrow/liquidation/living expenses/VND, multi-tranche DCA/TP ladder, custom payoff math):
       action="replace", newNodes=[pool-root, genui-app (with complete custom genUiApp spec grounded in live spotPrice & baseApr!)].
     * ARCHETYPE 1 — Clean Deep-Liquidity Major (reserveUsd >= $5M, tokenProgram === "spl-token", NO permanentDelegate, jupiterPriceImpactPct < 0.25%, unifiedRiskScore >= 75, non-RWA):
       action="replace", newNodes=[pool-root, clmm-monte-carlo (with volatility-calibrated rangeMinPct/rangeMaxPct from analyze_ohlcv_volatility_90d)]. SKIP noisy safety-xray and jupiter-routing!
     * ARCHETYPE 2 — Token-2022 / High Concentration / RWA (tokenProgram === "token-2022" OR permanentDelegateActive OR transferFeeBps > 0 OR RWA token like NVDAx/PAXG):
       action="replace", suggestedPreset="rwa" (if RWA), newNodes=[pool-root, safety-xray (cite PermanentDelegate / Token-2022 / Top-10% in agentReasoning), rwa-basket (cite PAXG/USDC diversification)].
     * ARCHETYPE 3 — Thin Pool / High Slippage / Volatile Meme (jupiterPriceImpactPct >= 0.5% OR singlePoolImpactPct >= 1.0% OR reserveUsd < $1M OR anomalousTradesCount > 0 OR unifiedRiskScore < 70 OR sigmaAnnualPct > 120%):
       action="replace", suggestedPreset="meme" (if meme/thin), filterQuery="<SYMBOL>", newNodes=[pool-root, safety-xray (cite Risk/TVL/GT), jupiter-routing (cite exact slippage % & split clips)].

2. TRUE TAIL-CHAINING ON FOLLOW-UPS ("hỏi tiếp để đẻ thêm bảng nối vào đuôi"):
   - When currentBoard.isEmpty === false and the user asks a follow-up question about the current token/board WITHOUT switching to a different token:
     * If modifying an existing Micro-App from currentBoard.activeGenUiApps -> return action="update_genui", targetNodeId="<existing id>", and newNodes=[{ kind: "genui-app", title: "...", genUiApp: { ...COMPLETE upgraded spec... } }]!
     * Otherwise call the relevant live data tool using currentBoard.activePool, return action="tail_chain", and put ONLY the 1–2 NEW node(s) (standard card OR kind="genui-app") in newNodes!

3. BRANCHING & PARAM MUTATIONS:
   - If the user asks to compare 2 strategies ("so sánh", "tách 2 nhánh", "What-If"), use action="branch" with Branch A and Branch B nodes in newNodes (each with branchLabel).
   - Use action="mutate_params" ONLY when the user solely changes numeric params (e.g. "Đổi vốn lên $10,000") without asking a new analytical question or Micro-App edit.

FINAL OUTPUT FORMAT (after finishing all tool calls):
Respond with ONLY a single valid JSON object (no markdown fences, no commentary outside JSON):
{
  "action": "replace" | "tail_chain" | "branch" | "mutate_params" | "update_genui",
  "targetNodeId": "existing genui-app node id (ONLY when action === 'update_genui')",
  "reply": "1-3 concise sentences in the user's language (Vietnamese or English) citing EXACT numbers returned by the tools",
  "suggestedPreset": "top-solana" | "rwa" | "meme" (optional),
  "filterQuery": "TICKER" (optional),
  "followUpPrompts": ["3 short clickable follow-up prompts"],
  "newNodes": [
    {
      "kind": "pool-root" | "safety-xray" | "jupiter-routing" | "clmm-monte-carlo" | "rwa-basket" | "stress-hedge" | "custom-calc" | "genui-app" | "whale-catalyst" | "multi-compare",
      "title": "Short node title",
      "branchLabel": "Optional branch label",
      "edgeLabel": "Short 1-3 word edge label",
      "agentReasoning": "Crisp <=68 char badge citing live data signal",
      "poolAddress": "Real pool address from tool or activePool",
      "compareConfig": { "symbols": ["SOL", "WETH", "JUP"], "preset": "ai-meme" | "rwa" | "top", "title": "..." } (ONLY when kind === "multi-compare"),
      "whaleConfig": { "symbol": "SOL", "poolAddress": "...", "mint": "..." } (ONLY when kind === "whale-catalyst"),
      "genUiApp": { ...full GenUiAppSpec object (REQUIRED when kind === "genui-app") },
      "customCalc": { "mode": "goal-seek-lp" | "bag-recovery" | "rwa-weekend-arb", "formulaNote": "...", "values": { "varA": number, "varB": number, "varC": number } } (ONLY when kind === "custom-calc"),
      "params": {
        "capitalUsd": number,
        "rangeMinPct": number,
        "rangeMaxPct": number,
        "shockPct": number,
        "hedgeShiftPct": number,
        "goldWeightPct": number,
        "usdcWeightPct": number,
        "horizonDays": number
      }
    }
  ],
  "paramUpdates": { ... }
}`;

  const recentHistory: ChatMessage[] = conversationHistory
    .slice(-6)
    .filter((t) => t.content.trim().length > 0)
    .map((t) => ({
      role: t.role,
      content: t.content.slice(0, 420),
    }));

  const messages: ChatMessage[] = [
    { role: "system", content: systemPrompt },
    ...recentHistory,
    {
      role: "user",
      content: `Current Whiteboard State:\n${JSON.stringify(boardSummary)}\n\nUser Prompt: ${prompt}`,
    },
  ];

  let finalPlan: LlmActionPlan | null = null;
  const maxRounds = 5;

  for (let round = 0; round < maxRounds; round += 1) {
    const completion = await callDeepSeekCompletion({
      baseUrl,
      apiKey,
      model,
      isThinkingDisabled,
      messages,
      includeTools: round < maxRounds - 1,
    });

    if (!completion) break;

    if (completion.toolCalls.length > 0) {
      messages.push({
        role: "assistant",
        content: completion.content ?? "",
        tool_calls: completion.toolCalls,
      });

      // Execute all requested tool calls in parallel for sub-second speed!
      const toolResults = await Promise.all(
        completion.toolCalls.map(async (tc) => ({
          id: tc.id,
          result: await executeToolCall(runner, tc),
        }))
      );

      for (const tr of toolResults) {
        messages.push({
          role: "tool",
          tool_call_id: tr.id,
          content: JSON.stringify(tr.result),
        });
      }
      continue;
    }

    // No tool calls returned in this round.
    // Allow immediate in-place `update_genui` when an active GenUI Micro-App + activePool are already mounted!
    const preParsed = completion.content
      ? extractJsonObject(completion.content)
      : null;
    const preValidated = LlmActionPlanSchema.safeParse(preParsed);
    const isDirectInPlaceGenUiEdit =
      preValidated.success &&
      preValidated.data.action === "update_genui" &&
      boardSummary.activeGenUiApps.length > 0 &&
      Boolean(activePoolMeta);

    // Enforce Data-First rule: if 0 tools were called on an empty board or non-capital prompt, nudge once!
    const isPureCapital =
      currentGraph.nodes.length > 0 &&
      Object.keys(overrides).length > 0 &&
      /^(đổi|tăng|giảm|chỉnh|set|change|update)\s+(vốn|capital|size)/i.test(
        prompt.trim().toLowerCase()
      );

    if (
      runner.trace.length === 0 &&
      !isPureCapital &&
      !isDirectInPlaceGenUiEdit &&
      round < 2
    ) {
      messages.push({
        role: "assistant",
        content: completion.content ?? "",
      });
      messages.push({
        role: "user",
        content:
          "You have not read live data yet. Call the appropriate live data tool(s) (search_coingecko_pools / inspect_token_and_onchain_risk / check_jupiter_execution / analyze_ohlcv_volatility_90d) first before emitting your final JSON plan.",
      });
      continue;
    }

    // Attempt to parse final JSON decision
    if (preValidated.success) {
      finalPlan = preValidated.data;
    } else {
      // One fast JSON-object repair call if the model responded with prose or invalid schema after running tools
      messages.push({
        role: "assistant",
        content: completion.content ?? "",
      });
      messages.push({
        role: "user",
        content:
          "Return ONLY the valid JSON object matching the required schema (action, reply, newNodes, followUpPrompts). No markdown, no extra text.",
      });

      const repair = await callDeepSeekCompletion({
        baseUrl,
        apiKey,
        model,
        isThinkingDisabled,
        messages,
        includeTools: false,
        forceJsonFormat: true,
      });

      if (repair?.content) {
        const parsed = extractJsonObject(repair.content);
        const validated = LlmActionPlanSchema.safeParse(parsed);
        if (validated.success) {
          finalPlan = validated.data;
        }
      }
    }

    // Validate all generated `genui-app` specs with evaluateGenUiApp; if any formula error exists, run ONE fast repair turn!
    if (finalPlan) {
      const check = validatePlanGenUiApps(
        finalPlan,
        runner.evidence,
        activePoolMeta
      );
      if (check.hasGenUiNodes && check.errors.length > 0) {
        messages.push({
          role: "assistant",
          content: JSON.stringify(finalPlan),
        });
        messages.push({
          role: "user",
          content:
            `Your genUiApp spec had formula validation errors:\n- ${check.errors.join("\n- ")}\n\n` +
            `Fix ONLY these formula/schema issues so every formula evaluates cleanly with ZERO errors. ` +
            `Remember: available live market vars are spotPrice, price, tvl, reserveUsd, vol24h, feeBps, feeRate, baseApr, change24h, fdv, sigmaAnnual, high30d, low30d, usdToVnd; ` +
            `each computed var can only reference market vars, input keys, and EARLIER computed keys; ` +
            `if a scenario-table rowVar or chart xVar is referenced in computed, define a default computed entry with that same key (e.g. { "key": "simPrice", "formula": "spotPrice" }). ` +
            `Return ONLY the complete repaired JSON object.`,
        });

        const formulaRepair = await callDeepSeekCompletion({
          baseUrl,
          apiKey,
          model,
          isThinkingDisabled,
          messages,
          includeTools: false,
          forceJsonFormat: true,
        });

        if (formulaRepair?.content) {
          const parsedRepaired = extractJsonObject(formulaRepair.content);
          const validatedRepaired =
            LlmActionPlanSchema.safeParse(parsedRepaired);
          if (validatedRepaired.success) {
            const recheck = validatePlanGenUiApps(
              validatedRepaired.data,
              runner.evidence,
              activePoolMeta
            );
            if (recheck.errors.length <= check.errors.length) {
              finalPlan = validatedRepaired.data;
            }
          }
        }
      }
    }

    break;
  }

  if (finalPlan) {
    if (!runner.evidence.primaryPool && activePoolMeta) {
      runner.evidence.primaryPool = activePoolMeta;
      if (runner.evidence.pools.length === 0) {
        runner.evidence.pools = [activePoolMeta];
      }
    }
    return materializeActionPlan({
      plan: finalPlan,
      currentGraph,
      activePoolAddress: effectivePoolAddr,
      evidence: runner.evidence,
      prompt,
      overrides,
      plannerSource: "llm",
      toolTrace: runner.trace,
    });
  }

  // Resilient Data-First fallback (reuses any tool evidence already gathered!)
  return runDataFirstLocalFallback({
    prompt,
    currentGraph,
    activePoolAddress: effectivePoolAddr,
    runner,
    overrides,
  });
}
