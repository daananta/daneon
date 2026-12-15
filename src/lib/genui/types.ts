import { z } from "zod";
import type { ReplayMarket } from "./replay-series";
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

export interface LlmUsageTelemetry {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cacheHitTokens: number;
  cacheMissTokens: number;
  cacheHitRatePct: number;
  estimatedCostUsd: number | null;
  model: string;
}

export interface PinnedElementContext {
  nodeId: string;
  targetId: string;
  kind: string;
  label: string;
  widgetIndex?: number;
  itemIndex?: number;
  inputKey?: string;
  stepId?: string;
  formula?: string;
  currentValueText?: string;
  contextSnippet?: string;
}

export interface RefreshPlanTarget {
  nodeId?: string;
  specId?: string;
  mint?: string;
  symbol?: string;
  poolAddress?: string;
  venue?: string;
  mode?: "token-audit" | "strategy" | "wallet-audit";
  ir?: unknown;
}

export interface AgentGenUiRequest {
  prompt: string;
  currentGraph: WhiteboardGraphState;
  activePoolAddress: string;
  activeSpotPriceUsd?: number;
  selectedNodeId?: string;
  locale?: "vi" | "en";
  sessionId?: string;
  conversationHistory?: ConversationTurn[];
  walletAddress?: string | null;
  demoPortfolio?: SolanaWalletPortfolio | null;
  forceLlmRetry?: boolean;
  pinnedTarget?: PinnedElementContext | null;
  refreshTarget?: RefreshPlanTarget | null;
  onTrace?: (step: AgentToolStep) => void;
}

export type FallbackTier =
  | "llm"
  | "composable-fallback"
  | "preset-fallback"
  | "generic-fallback";

export interface FallbackNotice {
  isFallback: boolean;
  tier: FallbackTier;
  reason?: string;
  droppedElements?: string[];
}

export type SemanticFidelityStatus = "exact" | "partial" | "mismatch";

export interface SemanticFidelityResult {
  status: SemanticFidelityStatus;
  checksPassed: number;
  checksTotal: number;
  missingProtocols: string[];
  missingParams: string[];
  missingDeliverables: string[];
  issues: string[];
}

export type LlmPlannerFailureReason =
  | "api_error"
  | "timeout"
  | "truncated"
  | "json_parse"
  | "schema_invalid"
  | "math_audit_failed"
  | "semantic_fidelity_failed"
  | "routing_rejected";

export interface AgentGenUiResponse {
  updatedNodeId?: string;
  action?: "reply" | "replace" | "tail_chain" | "branch" | "mutate_params" | "update_genui";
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
  llmUsage?: LlmUsageTelemetry | null;
  mathAudit?: GenUiMathAudit | null;
  verdictChecklist?: PreTradeVerdictSummary | null;
  fallbackNotice?: FallbackNotice | null;
}

export interface VolatilityAnalysis {
  poolAddress: string;
  candleCount: number;
  source: string;
  spotPrice: number;
  sigmaDailyPct: number;
  sigmaAnnualPct: number;
  band30dPct: number;
  /** Signed fifth percentile of single-bar returns. This is not a positive loss bound. */
  var95Pct: number;
  worstBarReturnPct: number;
  intervalSeconds: number;
  assumedDaily: boolean;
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
  sigmaAnnualPct: number | null;
  maxDrawdown90dPct: number | null;
  smoothAprWidePct: number;
  smoothAprMidPct: number;
  smoothAprTightPct: number;
}

export const MIN_RWA_RESERVE_USD = 150_000;

export interface MultiPoolScanEvidence {
  /** Highest trusted PAXG liquidity observed, including pools below the allocation floor. */
  goldReserveUsd?: number | null;
  primaryCrypto: MultiPoolScanCandidate;
  secondaryCrypto: MultiPoolScanCandidate | null;
  goldRwa: MultiPoolScanCandidate | null;
  equityRwa: MultiPoolScanCandidate | null;
  scannedCount: number;
  filteredOutCount: number;
  jupiterSlippagePct: number | null;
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
  ohlcvMarket?: ReplayMarket;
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
  stopLossPct?: number;
  takeProfitPct?: number;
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

const optionalTruncatedString = (maxLen: number) =>
  z
    .union([z.string(), z.null()])
    .transform((v) => {
      if (v === null) return undefined;
      const trimmed = v.trim();
      return trimmed.length > 0 ? trimmed.slice(0, maxLen) : undefined;
    })
    .optional();

const nullishOptional = <T extends z.ZodTypeAny>(inner: T) =>
  z
    .union([inner, z.null()])
    .transform((v): z.infer<T> | undefined => (v === null ? undefined : v))
    .optional();

const optFiniteNumber = z
  .union([z.number(), z.string(), z.null()])
  .transform((v) => {
    if (v === null) return undefined;
    const n = typeof v === "number" ? v : Number(v);
    return Number.isFinite(n) ? n : undefined;
  })
  .optional();

export const PartialParamsSchema = z.object({
  capitalUsd: optFiniteNumber,
  rangeMinPct: optFiniteNumber,
  rangeMaxPct: optFiniteNumber,
  shockPct: optFiniteNumber,
  hedgeShiftPct: optFiniteNumber,
  goldWeightPct: optFiniteNumber,
  usdcWeightPct: optFiniteNumber,
  horizonDays: optFiniteNumber,
});

export const DeclarativeNodeSpecSchema = z.object({
  kind: NodeKindSchema,
  title: z
    .string()
    .transform((s) => s.trim().slice(0, 100))
    .refine((s) => s.length >= 2, { message: "Title must be at least 2 characters" }),
  branchLabel: optionalTruncatedString(48),
  edgeLabel: optionalTruncatedString(40),
  agentReasoning: optionalTruncatedString(200),
  poolAddress: optionalTruncatedString(80),
  params: nullishOptional(PartialParamsSchema),
  customCalc: nullishOptional(CustomCalcConfigSchema),
  genUiApp: z.unknown().optional(),
  genUiValues: z
    .union([z.record(z.union([z.number(), z.string(), z.null()])), z.null()])
    .transform((rec) => {
      if (rec === null) return undefined;
      const out: Record<string, number> = {};
      for (const [k, raw] of Object.entries(rec)) {
        if (raw === null) continue;
        const n = typeof raw === "number" ? raw : Number(raw);
        if (Number.isFinite(n)) out[k] = n;
      }
      return Object.keys(out).length > 0 ? out : undefined;
    })
    .optional(),
  compareConfig: nullishOptional(MultiCompareNodeConfigSchema),
  whaleConfig: nullishOptional(WhaleCatalystNodeConfigSchema),
});

export const LlmActionPlanSchema = z.object({
  action: z.enum([
    "replace",
    "tail_chain",
    "branch",
    "mutate_params",
    "update_genui",
  ]),
  targetNodeId: optionalTruncatedString(64),
  reply: z
    .string()
    .transform((s) => s.trim().slice(0, 1400))
    .refine((s) => s.length >= 4, { message: "Reply must be at least 4 characters" }),
  suggestedPreset: z
    .union([z.enum(["top-solana", "rwa", "meme"]), z.literal(""), z.null()])
    .transform((v) => (v === null || v === "" ? undefined : v))
    .optional(),
  filterQuery: optionalTruncatedString(32),
  followUpPrompts: z
    .union([
      z.array(
        z
          .union([z.string(), z.null()])
          .transform((s) => (s === null ? "" : s.trim().slice(0, 200))),
      ),
      z.null(),
    ])
    .transform((arr) => {
      if (arr === null) return undefined;
      const cleaned = arr.filter((s) => s.length >= 4).slice(0, 5);
      return cleaned.length > 0 ? cleaned : undefined;
    })
    .optional(),
  newNodes: z
    .union([z.array(DeclarativeNodeSpecSchema), z.null()])
    .transform((arr) => (arr ?? []).slice(0, 6))
    .default([]),
  paramUpdates: nullishOptional(PartialParamsSchema),
});

export type LlmActionPlan = z.infer<typeof LlmActionPlanSchema>;
export type DeclarativeNodeSpec = z.infer<typeof DeclarativeNodeSpecSchema>;
