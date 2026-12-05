import { z } from "zod";

export interface SolanaPool {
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
  priceChange24h: number;
  volume24hUsd: number;
  reserveUsd: number;
  fdvUsd: number | null;
  buys24h: number;
  sells24h: number;
  poolCreatedAt: string | null;
  feeTierBps: number;
  estimatedBaseApr: number;
  healthScore: number;
  healthLabel: "Strong" | "Moderate" | "Thin";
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
  categories: string[];
  recentTrades: RecentPoolTrade[];
  whaleTradesCount: number;
  anomalousTradesCount: number;
  buyVolumeSharePct: number;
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
  inRangePct: number;
  estFeeApr: number;
  estFees30dUsd: number;
  ilAtMinPct: number;
  ilAtMaxPct: number;
  net30dExpectedUsd: number;
  breakevenDropPct: number;
  payoffCurve: Array<{
    priceChangePct: number;
    simulatedPrice: number;
    lpValueUsd: number;
    hodlValueUsd: number;
    ilPct: number;
    feesIncludedUsd: number;
  }>;
}

export interface ExecutionQualityResult {
  orderSizeUsd: number;
  estimatedSlippagePct: number;
  slippageCostUsd: number;
  maxSafeOrder1PctUsd: number;
  recommendedSplits: number;
  verdict: "Clean Fill" | "Noticeable Impact" | "High Slippage Risk";
  depthCurve: Array<{
    sizeUsd: number;
    slippagePct: number;
    costUsd: number;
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

export interface BasketBacktestResult {
  basketReturnPct: number;
  benchmarkReturnPct: number;
  alphaPct: number;
  maxDrawdownPct: number;
  sharpeProxy: number;
  series: BasketPoint[];
}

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
