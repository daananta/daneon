import { z } from "zod";

export interface SolanaPool {
  /** Observation time of the market snapshot. Never use compilation time as a quote timestamp. */
  observation?: { source: "coingecko-pro" | "geckoterminal-public"; observedAt: number };
  address: string;
  name: string;
  baseSymbol: string;
  quoteSymbol: string;
  baseMint: string;
  quoteMint: string;
  baseImageUrl?: string | null;
  coingeckoCoinId?: string | null;
  dexId: string;
  dexName: string;
  priceUsd: number;
  quotePriceUsd?: number;
  priceChange24h: number | null;
  volume24hUsd: number | null;
  activity1hPct?: number | null;
  reserveUsd: number;
  fdvUsd: number | null;
  marketCapUsd?: number | null;
  buys24h: number | null;
  sells24h: number | null;
  poolCreatedAt: string | null;
  feeTierBps: number | null;
  feeObservation?: import("./market-risk/pool-fees").FeeObservation;
  clmmObservation?: import("./market-risk/pool-fees").ClmmObservation;
  estimatedBaseApr: number | null;
  healthScore: number | null;
  healthLabel: "Strong" | "Moderate" | "Thin" | null;
  isSolPaired: boolean;
  geckoTerminalUrl: string;
  jupiterSwapUrl: string;
  suspiciousFlags?: string[];
}

export interface OhlcvCandle {
  timestamp: number;
  dateLabel: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface LiveTradeRecord {
  receipt?: import("@/lib/swap-receipt").SwapReceipt | null;
  lastValidBlockHeight?: number | null;
  messageHash?: string;
  messageMismatch?: boolean;
  statusObservedAt?: number;
  solUsdAtSubmission?: number;
  quotedOutRaw?: string;
  minimumOutRaw?: string;
  inputMint?: string;
  outputMint?: string;
  amountRaw?: string;
  id: string;
  walletAddress: string;
  side: "buy" | "sell";
  mint: string;
  symbol: string;
  inAmountUi: number;
  inSymbol: string;
  outAmountUi: number;
  outSymbol: string;
  notionalUsd: number;
  priceImpactPct: number;
  routeLabels: string[];
  signature: string;
  mainnetSlot: number | null;
  unitsConsumed: number | null;
  confirmationStatus: "finalized" | "confirmed" | "processed" | "submitted" | "expired" | "failed";
  timestamp: string;
}

export interface RecentPoolTrade {
  txHash: string;
  blockTimestamp: string;
  kind: "buy" | "sell";
  volumeUsd: number;
  priceUsd: number;
  traderAddress: string;
  isAnomalous: boolean;
}

export interface TokenSafetyIntel {
  mint: string;
  poolAddress: string;
  symbol: string;
  name: string;
  imageUrl: string | null;
  gtScore: number | null;
  gtVerified: boolean;
  isHoneypot: boolean | null;
  mintAuthority: string | null;
  freezeAuthority: string | null;
  holdersCount: number | null;
  top10HolderPct: number | null;
  holderUpdatedAt?: number;
  categories: string[];
  recentTrades: RecentPoolTrade[];
  whaleTradesCount: number;
  anomalousTradesCount: number;
  buyVolumeSharePct: number | null;
  verdict: "Clean" | "Caution" | "High Risk";
  verdictReasons: string[];
  source: "coingecko-pro" | "geckoterminal-public" | "fallback";
}

export const LegoPanelNameSchema = z.enum([
  "PoolScoutPanel",
  "TokenSafetyXRayPanel",
  "ExecutionSlippagePanel",
  "ClmmRangeLabPanel",
  "BasketBacktestPanel",
  "ShockwaveDecisionPanel",
]);

export type LegoPanelName = z.infer<typeof LegoPanelNameSchema>;

export const WorkspaceScenarioSchema = z.enum([
  "pre-buy-safety",
  "clmm-lp",
  "rwa-basket",
  "custom-append",
]);

export type WorkspaceScenario = z.infer<typeof WorkspaceScenarioSchema>;

export const PoolPresetSchema = z.enum(["top-solana", "rwa", "meme"]);
export type PoolPreset = z.infer<typeof PoolPresetSchema>;

export const RiskProfileSchema = z.enum(["conservative", "balanced", "aggressive"]);
export type RiskProfile = z.infer<typeof RiskProfileSchema>;

export const WorkspacePlanSchema = z.object({
  title: z.string().min(3).max(100),
  summary: z.string().min(10).max(280),
  scenario: WorkspaceScenarioSchema,
  mode: z.enum(["replace", "append"]),
  panels: z.array(LegoPanelNameSchema).min(1).max(6),
  poolPreset: PoolPresetSchema.default("top-solana"),
  capitalUsd: z.number().min(50).max(1_000_000),
  riskProfile: RiskProfileSchema,
  filterQuery: z.string().max(40),
  preferredQuote: z.enum(["any", "USDC", "SOL"]),
  rangeMinPct: z.number().min(-60).max(-2),
  rangeMaxPct: z.number().min(2).max(120),
  shockPct: z.number().min(-50).max(50),
  hedgeShiftPct: z.number().min(0).max(60),
  goldWeightPct: z.number().min(0).max(60).default(25),
  usdcWeightPct: z.number().min(0).max(50).default(15),
  guardrails: z.array(z.string().min(4).max(140)).min(2).max(4),
  plannerSource: z.enum(["llm", "local"]).optional(),
});

export type WorkspacePlan = z.infer<typeof WorkspacePlanSchema>;

export interface A2uiWorkspaceDataModel {
  selectedPoolAddress: string;
  capitalUsd: number;
  rangeMinPct: number;
  rangeMaxPct: number;
  shockPct: number;
  hedgeShiftPct: number;
  goldWeightPct: number;
  usdcWeightPct: number;
  scenarioLabel: string;
}

export interface LpSimulationResult {
  spotPrice: number;
  minPrice: number;
  maxPrice: number;
  capitalUsd: number;
  capitalEfficiency: number;
  inRangePct: number | null;
  estFeeApr: number | null;
  estFees30dUsd: number | null;
  ilAtMinPct: number;
  ilAtMaxPct: number;
  net30dExpectedUsd: number | null;
  breakevenDropPct: number | null;
  payoffCurve: Array<{
    priceChangePct: number;
    simulatedPrice: number;
    lpValueUsd: number;
    hodlValueUsd: number;
    ilPct: number;
    feesIncludedUsd: number | null;
  }>;
}

export interface ExecutionQualityResult {
  orderSizeUsd: number;
  estimatedSlippagePct: number | null;
  slippageCostUsd: number | null;
  maxSafeOrder1PctUsd: number | null;
  recommendedSplits: number | null;
  verdict: "Unavailable" | "Clean Fill" | "Noticeable Impact" | "High Slippage Risk";
  depthCurve: Array<{
    sizeUsd: number;
    slippagePct: number | null;
    costUsd: number | null;
  }>;
}

export interface ShockwaveNode {
  symbol: string;
  role: "core" | "paired" | "hedge";
  impactPct: number;
  note: string;
}

export interface ShockwaveResult {
  shockPct: number;
  unhedgedImpactPct: number;
  unhedgedPnlUsd: number;
  hedgedImpactPct: number;
  hedgedPnlUsd: number;
  drawdownSavedUsd: number;
  outOfRangeTriggered: boolean;
  compoundSolRisk: boolean;
  nodes: ShockwaveNode[];
}

export interface BasketPoint {
  dateLabel: string;
  basketIndex: number;
  benchmarkIndex: number;
}

export type BasketBacktestResult = {
  series: BasketPoint[];
  sharpeProxy: number | null;
} & ({
  available: true;
  basketReturnPct: number;
  benchmarkReturnPct: number;
  alphaPct: number;
  maxDrawdownPct: number;
} | {
  available: false;
  basketReturnPct: null;
  benchmarkReturnPct: null;
  alphaPct: null;
  maxDrawdownPct: null;
});

export interface DecisionLogEntry {
  id: string;
  createdAt: string;
  prompt: string;
  labMode: string;
  poolAddress: string;
  poolName: string;
  dexName: string;
  entryPriceUsd: number;
  capitalUsd: number;
  rangeMinPrice: number;
  rangeMaxPrice: number;
  estFeeApr: number;
  shockPct: number;
  hedgeShiftPct: number;
  geckoTerminalUrl: string;
  jupiterSwapUrl: string;
}
