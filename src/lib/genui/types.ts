import { z } from "zod";
import type {
  GenUiAppSpec,
  GenUiMathAudit,
  HistoricalCandlePoint,
  HistoricalGoldPoint,
} from "@/lib/genui-engine";
import type {
  JupiterLiveQuoteBundle,
  PreTradeVerdictSummary,
  SolanaMintOnChainIntel,
  UnifiedSolanaRiskSummary,
} from "@/lib/solana-onchain";
import type { SolanaWalletPortfolio } from "@/lib/solana-wallet-client";
import type { WalletSurgeryReport } from "@/lib/solana-wallet-surgery";
import type { PoolPreset, SolanaPool, TokenSafetyIntel } from "@/lib/types";
import type { AgentToolStep, WhiteboardGraphState } from "@/whiteboard/types";

export interface ConversationTurn {
  role: "user" | "assistant";
  content: string;
}

export interface AgentGenUiRequest {
  prompt: string;
  currentGraph: WhiteboardGraphState;
  activePoolAddress: string;
  locale?: "vi" | "en";
  sessionId?: string;
  conversationHistory?: ConversationTurn[];
  walletAddress?: string | null;
  demoPortfolio?: SolanaWalletPortfolio | null;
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
  sessionId?: string;
  llmCallsUsed?: number;
  mathAudit?: GenUiMathAudit | null;
  verdictChecklist?: PreTradeVerdictSummary | null;
}

export interface VolatilityAnalysis {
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

export interface RiskInspectionResult {
  mint: string;
  poolAddress: string;
  symbol: string;
  coingecko: TokenSafetyIntel;
  onChain: SolanaMintOnChainIntel;
  unified: UnifiedSolanaRiskSummary;
  effectiveTop10Pct: number | null;
}

export interface MultiPoolScanCandidate {
  pool: SolanaPool;
  category: "crypto-major" | "crypto-eco" | "rwa-gold" | "rwa-equity";
  sigmaAnnualPct: number;
  maxDrawdown90dPct: number;
  smoothAprWidePct: number;
  smoothAprMidPct: number;
  smoothAprTightPct: number;
}

export interface MultiPoolScanEvidence {
  primaryCrypto: MultiPoolScanCandidate;
  secondaryCrypto: MultiPoolScanCandidate | null;
  goldRwa: MultiPoolScanCandidate | null;
  equityRwa: MultiPoolScanCandidate | null;
  scannedCount: number;
  filteredOutCount: number;
  jupiterSlippagePct: number;
  solCandles90d: HistoricalCandlePoint[];
  goldCandles90d: HistoricalGoldPoint[];
  ohlcvSource: string;
}

export interface GatheredEvidence {
  pools: SolanaPool[];
  primaryPool: SolanaPool | null;
  poolsByMint?: Record<string, SolanaPool>;
  risk: RiskInspectionResult | null;
  risksByMint?: Record<string, RiskInspectionResult>;
  jupiter: (JupiterLiveQuoteBundle & { recommendedSplits: number }) | null;
  jupiterByMint?: Record<string, JupiterLiveQuoteBundle & { recommendedSplits: number }>;
  volatility: VolatilityAnalysis | null;
  ohlcvCandles?: HistoricalCandlePoint[];
  ohlcvSource?: string;
  goldOhlcvCandles?: HistoricalGoldPoint[];
  multiPoolScan?: MultiPoolScanEvidence | null;
  walletSurgery?: WalletSurgeryReport | null;
}

export interface ExtractedOverrides {
  capitalUsd?: number;
  maxLossUsd?: number;
  walletAddress?: string;
  shockPct?: number;
  rangeMinPct?: number;
  rangeMaxPct?: number;
  hedgeShiftPct?: number;
  goldWeightPct?: number;
  usdcWeightPct?: number;
  horizonDays?: number;
}

export interface BespokeGenUiFallbackMatch {
  spec: GenUiAppSpec;
  title: string;
  edgeLabel: string;
}

export interface OpenAiToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: OpenAiToolCall[];
  tool_call_id?: string;
}

export const NodeKindSchema = z.enum([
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
  "execution-flow",
]);

export const MultiCompareNodeConfigSchema = z.object({
  symbols: z.array(z.string().min(1).max(16)).max(4).optional(),
  preset: z.enum(["ai-meme", "rwa", "top"]).optional(),
  title: z.string().max(100).optional(),
});

export const WhaleCatalystNodeConfigSchema = z.object({
  symbol: z.string().max(16).optional(),
  poolAddress: z.string().max(80).optional(),
  mint: z.string().max(80).optional(),
});

export const CustomCalcSliderSchema = z.object({
  key: z.enum(["varA", "varB", "varC"]),
  label: z.string().min(1).max(48),
  min: z.number(),
  max: z.number(),
  step: z.number().positive(),
  defaultValue: z.number(),
  unit: z.enum(["$", "%", "days", "x"]),
});

export const CustomCalcConfigSchema = z.object({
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

export const PartialParamsSchema = z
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

export const DeclarativeNodeSpecSchema = z.object({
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

export const LlmActionPlanSchema = z.object({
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

export type LlmActionPlan = z.infer<typeof LlmActionPlanSchema>;
export type DeclarativeNodeSpec = z.infer<typeof DeclarativeNodeSpecSchema>;
