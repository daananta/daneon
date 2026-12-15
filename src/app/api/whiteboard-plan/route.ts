import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { acquireConcurrencySlot } from "@/lib/concurrency-limit";
import { sanitizeUpstreamError } from "@/lib/error-sanitize";
import { uiAmountToRawString } from "@/lib/swap-utils";
import { SOL_MINT } from "@/lib/solana-assets";
import {
  runAgentGenUi,
  type ConversationTurn,
} from "@/lib/agent-genui";
import type { PinnedElementContext, RefreshPlanTarget } from "@/lib/genui/types";
import { validateStrategyIR } from "@/lib/strategy-ir/validator";
import {
  GenUiExecutionEdgeSpecSchema,
  GenUiAppSpecSchema,
  parseAndNormalizeGenUiAppSpec,
} from "@/lib/genui-engine";
import {
  getOrCreateSession,
  hashClientKey,
  runWithSessionClientScope,
} from "@/lib/harness/session-store";
import {
  checkRateLimit,
  getClientIp,
  readJsonBodyWithLimit,
  validatePromptLength,
} from "@/lib/rate-limit";
import {
  DEFAULT_NODE_PARAMS,
  normalizeNodeParams,
  sanitizeNodeId,
} from "@/whiteboard/layout";
import type { ExecutionFlowConfig } from "@/lib/execution-flow";
import {
  isValidSolanaPubkey,
  type SolanaWalletPortfolio,
} from "@/lib/solana-wallet-client";
import type {
  AgentToolStep,
  WhiteboardGraphState,
} from "@/whiteboard/types";

export const maxDuration = 60;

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
  "execution-flow",
  "portfolio",
  "new-tab",
]);

const MultiCompareConfigSchema = z.object({
  symbols: z.array(z.string().min(1).max(20)).max(4).optional(),
  preset: z.enum(["ai-meme", "rwa", "top"]).optional(),
  title: z.string().max(96).optional(),
});

const WhaleCatalystConfigSchema = z.object({
  symbol: z.string().max(20).optional(),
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
  formulaNote: z.string().max(180),
  sliders: z.array(CustomCalcSliderSchema).min(1).max(3),
  values: z
    .object({
      varA: z.number().optional(),
      varB: z.number().optional(),
      varC: z.number().optional(),
    })
    .partial()
    .optional(),
});

const ExecutionProtocolSchema = z.enum([
  "solana-audit",
  "jupiter",
  "orca",
  "raydium",
  "meteora",
  "kamino",
  "jito",
  "reserve",
]);

const ExecutionStepActionKindSchema = z.enum([
  "audit",
  "buy",
  "sell",
  "lp-deposit",
  "lp-withdraw",
  "kamino-collateral",
  "kamino-borrow",
  "kamino-supply",
  "kamino-repay",
  "stake",
  "unstake",
  "hold",
  "external-manual",
]);

const ExecutionStepFundingSourceSchema = z.enum([
  "wallet",
  "prior-step",
  "borrowed",
  "lp-prep",
]);

function isSafeHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function hasUnsafeDeepLinkInGraph(rawGraph: unknown): boolean {
  if (!rawGraph || typeof rawGraph !== "object") return false;
  const nodes = (rawGraph as { nodes?: unknown }).nodes;
  if (!Array.isArray(nodes)) return false;
  for (const node of nodes) {
    if (!node || typeof node !== "object") continue;
    const flow = (node as { executionFlowConfig?: unknown }).executionFlowConfig;
    if (!flow || typeof flow !== "object") continue;
    const steps = (flow as { steps?: unknown }).steps;
    if (!Array.isArray(steps)) continue;
    for (const step of steps) {
      if (!step || typeof step !== "object") continue;
      const url = (step as { deepLinkUrl?: unknown }).deepLinkUrl;
      if (typeof url === "string" && !isSafeHttpUrl(url)) {
        return true;
      }
    }
  }
  return false;
}

const ExecutionStepSpecSchema = z.object({
  id: z.string().min(1).max(64),
  stepNumber: z.number().int().min(1).max(32),
  protocol: ExecutionProtocolSchema,
  actionKind: ExecutionStepActionKindSchema.optional(),
  isExternalManualStep: z.boolean().optional(),
  feedsLpStepId: z.string().max(64).optional(),
  repayTargetStepId: z.string().max(64).optional(),
  fundedByPriorSell: z.boolean().optional(),
  fundingSource: ExecutionStepFundingSourceSchema.optional(),
  dependsOnStepId: z.string().max(64).optional(),
  dependsOnStepIds: z.array(z.string().max(64)).max(8).optional(),
  branchGroup: z.string().max(48).optional(),
  loopIterations: z.number().int().min(1).max(20).optional(),
  tokenAmountUi: z.number().finite().min(0).max(1_000_000_000_000).optional(),
  tokenAmountFormula: z.string().max(500).optional(),
  tokenAmountUnit: z.string().max(24).optional(),
  collateralAmountUsd: z.number().finite().min(0).max(1_000_000_000).optional(),
  collateralAmountFormula: z.string().max(500).optional(),
  collateralSymbol: z.string().max(24).optional(),
  secondaryInputSymbol: z.string().max(24).optional(),
  secondaryInputMint: z.string().max(64).optional(),
  titleVi: z.string().min(1).max(160),
  titleEn: z.string().min(1).max(160),
  subtitleVi: z.string().max(320),
  subtitleEn: z.string().max(320),
  titleTemplateVi: z.string().max(160).optional(),
  titleTemplateEn: z.string().max(160).optional(),
  subtitleTemplateVi: z.string().max(320).optional(),
  subtitleTemplateEn: z.string().max(320).optional(),
  inputMint: z.string().max(64),
  inputSymbol: z.string().max(24),
  outputMint: z.string().max(64),
  outputSymbol: z.string().max(24),
  amountUsd: z.number().finite().min(0).max(1_000_000_000),
  amountFormula: z.string().max(500).optional(),
  conditionFormula: z.string().max(300).optional(),
  poolAddress: z.string().max(80).optional(),
  rangePct: z.number().finite().min(0).max(500).optional(),
  rangeFormula: z.string().max(300).optional(),
  lowerRangePct: z.number().finite().min(0).max(500).optional(),
  upperRangePct: z.number().finite().min(0).max(500).optional(),
  lowerRangeFormula: z.string().max(300).optional(),
  upperRangeFormula: z.string().max(300).optional(),
  slippageBps: z.number().finite().min(0).max(5_000).optional(),
  deepLinkUrl: z
    .string()
    .max(512)
    .refine(isSafeHttpUrl, "deepLinkUrl must use https: or http: scheme"),
  deepLinkLabel: z.string().max(48),
});

const ExecutionFlowConfigSchema = z.object({
  specId: z.string().max(80).optional(),
  titleVi: z.string().min(1).max(160),
  titleEn: z.string().min(1).max(160),
  sourceGenUiNodeId: z.string().max(64).optional(),
  baseSymbol: z.string().max(24),
  baseMint: z.string().max(64),
  poolAddress: z.string().max(80),
  steps: z.array(ExecutionStepSpecSchema).max(20),
  edges: z.array(GenUiExecutionEdgeSpecSchema).max(32).optional(),
});

const NodeParamsSchema = z.object({
  capitalUsd: z.number().default(DEFAULT_NODE_PARAMS.capitalUsd),
  rangeMinPct: z.number().default(DEFAULT_NODE_PARAMS.rangeMinPct),
  rangeMaxPct: z.number().default(DEFAULT_NODE_PARAMS.rangeMaxPct),
  shockPct: z.number().default(DEFAULT_NODE_PARAMS.shockPct),
  hedgeShiftPct: z.number().default(DEFAULT_NODE_PARAMS.hedgeShiftPct),
  goldWeightPct: z.number().default(DEFAULT_NODE_PARAMS.goldWeightPct),
  usdcWeightPct: z.number().default(DEFAULT_NODE_PARAMS.usdcWeightPct),
  horizonDays: z.number().default(DEFAULT_NODE_PARAMS.horizonDays),
});

const NodeItemSchema = z.object({
  id: z.string().min(1).max(64),
  kind: NodeKindSchema,
  title: z.string().min(1).max(80),
  branchLabel: z.string().max(48).optional(),
  agentReasoning: z.string().max(160).optional(),
  poolAddress: z.string().default(""),
  collapsed: z.boolean().optional(),
  expanded: z.boolean().optional(),
  boardExpanded: z.boolean().optional(),
  params: NodeParamsSchema.partial().optional(),
  customCalc: CustomCalcConfigSchema.optional(),
  genUiApp: z.unknown().optional(),
  genUiValues: z
    .record(z.string(), z.number().finite())
    .refine(
      (obj) => Object.keys(obj).length <= 60,
      "genUiValues cannot exceed 60 keys"
    )
    .optional(),
  compareConfig: MultiCompareConfigSchema.optional(),
  whaleConfig: WhaleCatalystConfigSchema.optional(),
  executionFlowConfig: ExecutionFlowConfigSchema.optional(),
  position: z
    .object({
      x: z.number(),
      y: z.number(),
    })
    .optional(),
  width: z.number().finite().positive().optional(),
  height: z.number().finite().positive().optional(),
});

const EdgeItemSchema = z.object({
  id: z.string().min(1).max(80),
  source: z.string().min(1).max(64),
  target: z.string().min(1).max(64),
  label: z.string().max(40).optional(),
});

const GraphStateSchema = z.object({
  nodes: z.array(NodeItemSchema).max(40).default([]),
  edges: z.array(EdgeItemSchema).max(80).default([]),
});

const ConversationTurnSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().max(1200),
});

const PinnedElementContextSchema = z.object({
  nodeId: z.string().min(1).max(64),
  targetId: z.string().min(1).max(96),
  kind: z.string().min(1).max(40),
  label: z.string().min(1).max(160),
  widgetIndex: z.number().int().min(0).max(40).optional(),
  itemIndex: z.number().int().min(0).max(40).optional(),
  inputKey: z.string().max(64).optional(),
  stepId: z.string().max(64).optional(),
  formula: z.string().max(400).optional(),
  currentValueText: z.string().max(120).optional(),
  contextSnippet: z.string().max(1600).optional(),
});

function parsePinnedTarget(raw: unknown): PinnedElementContext | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const parsed = PinnedElementContextSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  return {
    ...parsed.data,
    nodeId: sanitizeNodeId(parsed.data.nodeId, "node"),
  };
}

const RefreshPlanTargetSchema = z.object({
  nodeId: z.string().min(1).max(64).optional(),
  specId: z.string().min(1).max(80).optional(),
  mint: z.string().min(1).max(64).refine(isValidSolanaPubkey, "Invalid mint").optional(),
  symbol: z.string().min(1).max(24).optional(),
  poolAddress: z.string().min(1).max(80).refine(isValidSolanaPubkey, "Invalid poolAddress").optional(),
  venue: z.string().min(1).max(40).optional(),
  mode: z.enum(["token-audit", "strategy", "wallet-audit"]).optional(),
  ir: z.unknown().optional(),
});

function parseRefreshTarget(raw: unknown): RefreshPlanTarget | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const parsed = RefreshPlanTargetSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  let validatedIr: unknown = undefined;
  if (parsed.data.ir !== undefined) {
    const res = validateStrategyIR(parsed.data.ir);
    if (!res.ir) return undefined;
    validatedIr = res.ir;
  }
  return {
    ...(parsed.data.nodeId ? { nodeId: sanitizeNodeId(parsed.data.nodeId, "node") } : {}),
    ...(parsed.data.specId ? { specId: parsed.data.specId } : {}),
    ...(parsed.data.mint ? { mint: parsed.data.mint } : {}),
    ...(parsed.data.symbol ? { symbol: parsed.data.symbol } : {}),
    ...(parsed.data.poolAddress ? { poolAddress: parsed.data.poolAddress } : {}),
    ...(parsed.data.venue ? { venue: parsed.data.venue } : {}),
    ...(parsed.data.mode ? { mode: parsed.data.mode } : {}),
    ...(validatedIr ? { ir: validatedIr } : {}),
  };
}

const DemoHoldingSchema = z.object({
  mint: z.string().min(1).max(64),
  symbol: z.string().min(1).max(24),
  name: z.string().min(1).max(64),
  decimals: z.number().int().min(0).max(18),
  amountRaw: z.string().regex(/^[1-9]\d{0,19}$/).optional(),
  amount: z.number().finite().min(0),
  priceUsd: z.number().finite().min(0),
  valueUsd: z.number().finite().min(0),
  tokenProgram: z.enum(["native-sol", "spl-token", "token-2022"]).default("spl-token"),
}).refine(h => (h.tokenProgram !== "native-sol" || h.mint === SOL_MINT) &&
  (h.amountRaw === undefined || h.amountRaw === uiAmountToRawString(h.amount, h.decimals)));

const DemoPositionSchema = z.object({
  id: z.string().min(1).max(320),
  mint: z.string().min(1).max(320),
  protocol: z.enum(["kamino", "orca", "raydium", "meteora", "jito", "demo"]),
  protocolLabel: z.string().max(40),
  kind: z.enum(["lending-deposit", "lending-borrow", "clmm-lp", "liquid-staking"]),
  label: z.string().max(128),
  symbol: z.string().max(128),
  amountUi: z.number().finite().positive(),
  valueUsd: z.number().finite(),
  solscanUrl: z.literal("").default(""),
}).refine(p => p.kind === "lending-borrow" ? p.valueUsd <= 0 : p.valueUsd >= 0);

const DemoPortfolioSchema = z.object({
  address: z.string().min(1).max(64),
  rpcSource: z.string().max(48).default("demo-paper-wallet"),
  fetchedAt: z.string().max(48).default(() => new Date().toISOString()),
  solBalance: z.number().finite().min(0).default(0),
  solPriceUsd: z.number().finite().min(0).default(0),
  totalValueUsd: z.number().finite(),
  unpricedCount: z.number().int().nonnegative().optional(),
  defiIncomplete: z.boolean().optional(),
  defiPositions: z.array(DemoPositionSchema).max(100).optional(),
  tokenCount: z.number().int().min(0),
  token2022Count: z.number().int().min(0).default(0),
  holdings: z.array(DemoHoldingSchema).max(100),
});

function parseDemoPortfolio(raw: unknown): SolanaWalletPortfolio | null {
  if (!raw || typeof raw !== "object") return null;
  const parsed = DemoPortfolioSchema.safeParse(raw);
  return parsed.success ? { ...parsed.data, rpcSource: "demo-paper-wallet",
    defiIncomplete: parsed.data.defiIncomplete || !parsed.data.defiPositions } : null;
}

function parseIncomingGraph(
  rawGraph: unknown,
  activePoolAddress: string
): WhiteboardGraphState | null {
  const parsed = GraphStateSchema.safeParse(rawGraph ?? {});
  if (!parsed.success) return null;

  const persistentNodes = parsed.data.nodes.filter((n) => n.kind !== "new-tab");
  const persistentIds = new Set(persistentNodes.map((n) => sanitizeNodeId(n.id, "node")));

  if (persistentIds.size !== persistentNodes.length) return null;
  return {
    nodes: persistentNodes.map((n) => {
      const normalizedGenUiApp =
        n.genUiApp !== undefined
          ? GenUiAppSpecSchema.safeParse(n.genUiApp).data ?? parseAndNormalizeGenUiAppSpec(n.genUiApp) ?? undefined
          : undefined;
      return {
        id: sanitizeNodeId(n.id, "node"),
        kind: n.kind,
        title: n.title,
        ...(n.branchLabel ? { branchLabel: n.branchLabel } : {}),
        ...(n.agentReasoning ? { agentReasoning: n.agentReasoning } : {}),
        poolAddress: n.poolAddress || activePoolAddress,
        collapsed: Boolean(n.collapsed),
        ...(n.expanded ? { expanded: true } : {}),
        ...(typeof n.boardExpanded === "boolean" ? { boardExpanded: n.boardExpanded } : {}),
        params: normalizeNodeParams(n.params),
        ...(n.customCalc ? { customCalc: n.customCalc } : {}),
        ...(normalizedGenUiApp ? { genUiApp: normalizedGenUiApp } : {}),
        ...(n.genUiValues ? { genUiValues: n.genUiValues } : {}),
        ...(n.compareConfig ? { compareConfig: n.compareConfig } : {}),
        ...(n.whaleConfig ? { whaleConfig: n.whaleConfig } : {}),
        ...(n.executionFlowConfig
          ? {
              executionFlowConfig: n.executionFlowConfig satisfies ExecutionFlowConfig,
            }
          : {}),
        ...(n.position ? { position: n.position } : {}),
        ...(n.width !== undefined ? { width: n.width } : {}),
        ...(n.height !== undefined ? { height: n.height } : {}),
      };
    }),
    edges: parsed.data.edges
      .map((e) => ({
        id: sanitizeNodeId(e.id, "edge"),
        source: sanitizeNodeId(e.source, "node"),
        target: sanitizeNodeId(e.target, "node"),
        ...(e.label ? { label: e.label } : {}),
      }))
      .filter((e) => persistentIds.has(e.source) && persistentIds.has(e.target)),
  };
}

function parseConversationHistory(raw: unknown): ConversationTurn[] {
  if (!Array.isArray(raw)) return [];
  const turns: ConversationTurn[] = [];
  for (const item of raw.slice(-8)) {
    const parsed = ConversationTurnSchema.safeParse(item);
    if (parsed.success) {
      turns.push(parsed.data);
    }
  }
  return turns;
}

const PLAN_RATE_LIMIT = 24;
const PLAN_RATE_WINDOW_MS = 60_000;
const MAX_PROMPT_LENGTH = 2_000;
const MAX_PAYLOAD_BYTES = 256 * 1024;
const TURN_DEADLINE_MS = 50_000;

function createTurnAbortController(requestSignal: AbortSignal): {
  controller: AbortController;
  cleanup: () => void;
  isDeadlineExceeded: () => boolean;
} {
  const controller = new AbortController();
  let deadlineExceeded = false;
  const onRequestAbort = () => {
    controller.abort(requestSignal.reason ?? new Error("Client disconnected"));
  };
  if (requestSignal.aborted) {
    onRequestAbort();
  } else {
    requestSignal.addEventListener("abort", onRequestAbort, { once: true });
  }
  const deadlineTimer = setTimeout(() => {
    deadlineExceeded = true;
    controller.abort(new Error("Turn deadline exceeded (50s)"));
  }, TURN_DEADLINE_MS);
  const cleanup = () => {
    clearTimeout(deadlineTimer);
    requestSignal.removeEventListener("abort", onRequestAbort);
  };
  return {
    controller,
    cleanup,
    isDeadlineExceeded: () => deadlineExceeded,
  };
}

export async function POST(request: NextRequest) {
  const clientIp = getClientIp(request);
  const rateLimit = checkRateLimit(`whiteboard-plan:${clientIp}`, {
    limit: PLAN_RATE_LIMIT,
    windowMs: PLAN_RATE_WINDOW_MS,
  });

  if (!rateLimit.ok) {
    return NextResponse.json(
      {
        error: "Rate limit exceeded. Please wait before sending more AI requests.",
        retryAfterSec: rateLimit.retryAfterSec,
      },
      {
        status: 429,
        headers: {
          "Retry-After": String(rateLimit.retryAfterSec),
          "X-RateLimit-Remaining": "0",
          "Cache-Control": "no-store",
        },
      }
    );
  }

  const bodyRes = await readJsonBodyWithLimit(request, MAX_PAYLOAD_BYTES);
  if (!bodyRes.ok) {
    return NextResponse.json(
      { error: bodyRes.error },
      { status: bodyRes.status, headers: { "Cache-Control": "no-store" } }
    );
  }

  let release: (() => void) | null = null;
  try {
    const body =
      bodyRes.data && typeof bodyRes.data === "object" && !Array.isArray(bodyRes.data)
        ? (bodyRes.data as Record<string, unknown>)
        : {};
    const guarded = validatePromptLength(body.prompt, MAX_PROMPT_LENGTH);
    if (!guarded.ok) {
      return NextResponse.json(
        { error: guarded.error },
        { status: guarded.status, headers: { "Cache-Control": "no-store" } }
      );
    }
    const prompt = guarded.value;

    const rawActivePool =
      typeof body.activePoolAddress === "string"
        ? body.activePoolAddress.trim()
        : "";
    if (rawActivePool && !isValidSolanaPubkey(rawActivePool)) {
      return NextResponse.json(
        { error: "Invalid activePoolAddress: must be a valid Solana address" },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }
    const activePoolAddress = rawActivePool;

    const rawActiveSpotPrice = body.activeSpotPriceUsd;
    const activeSpotPriceUsd =
      typeof rawActiveSpotPrice === "number" &&
      Number.isFinite(rawActiveSpotPrice) &&
      rawActiveSpotPrice > 0 &&
      rawActiveSpotPrice < 10_000_000
        ? rawActiveSpotPrice
        : undefined;
    const requestedSessionId =
      typeof body.sessionId === "string" && /^ses_[a-f0-9]{32}$/.test(body.sessionId)
        ? body.sessionId.trim().slice(0, 64)
        : undefined;
    if (hasUnsafeDeepLinkInGraph(body.currentGraph)) {
      return NextResponse.json(
        { error: "Invalid deepLinkUrl: must use https: or http: URL scheme" },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }
    const currentGraph = parseIncomingGraph(
      body.currentGraph,
      activePoolAddress
    );
    if (!currentGraph) return NextResponse.json({ error: "Invalid workspace. No changes applied." }, {
      status: 400, headers: { "Cache-Control": "no-store" },
    });
    const selectedNodeId = typeof body.selectedNodeId === "string" ? sanitizeNodeId(body.selectedNodeId, "node") : undefined;
    const conversationHistory = parseConversationHistory(
      body.conversationHistory
    );
    const rawWalletAddress =
      typeof body.walletAddress === "string" ? body.walletAddress.trim() : "";
    if ((body.walletAddress != null && typeof body.walletAddress !== "string") ||
        (rawWalletAddress && !isValidSolanaPubkey(rawWalletAddress))) {
      return NextResponse.json(
        { error: "Invalid walletAddress: must be a valid Solana address" },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }
    const walletAddress = rawWalletAddress || null;
    const demoPortfolio = parseDemoPortfolio(body.demoPortfolio);
    const rawLocale =
      typeof body.locale === "string" ? body.locale.trim().toLowerCase() : "";
    const locale: "vi" | "en" | undefined =
      rawLocale === "en" || rawLocale.startsWith("en-")
        ? "en"
        : rawLocale === "vi" || rawLocale.startsWith("vi-")
          ? "vi"
          : undefined;
    const forceLlmRetry = body.forceLlmRetry === true;
    const pinnedTarget = parsePinnedTarget(body.pinnedTarget);
    if (body.pinnedTarget != null && !pinnedTarget) {
      return NextResponse.json({ error: "Invalid pinned target. No changes applied." }, {
        status: 400, headers: { "Cache-Control": "no-store" },
      });
    }
    const refreshTarget = parseRefreshTarget(body.refreshTarget);
    if (body.refreshTarget != null && !refreshTarget) {
      return NextResponse.json({ error: "Invalid refresh target. No changes applied." }, {
        status: 400, headers: { "Cache-Control": "no-store" },
      });
    }
    if (request.signal.aborted) return new Response(null, { status: 499, headers: { "Cache-Control": "no-store" } });

    release = acquireConcurrencySlot("whiteboard-plan", 12);
    if (!release) {
      return NextResponse.json({ error: "Planner at capacity" }, {
        status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "5" },
      });
    }
    const scopeKey = hashClientKey(clientIp);
    const { sessionId } = getOrCreateSession(requestedSessionId, scopeKey);
    const turn = createTurnAbortController(request.signal);
    const run = (onTrace?: (step: AgentToolStep) => void) =>
      runWithSessionClientScope(scopeKey, () => runAgentGenUi({
        prompt, currentGraph, selectedNodeId, activePoolAddress, activeSpotPriceUsd,
        locale, sessionId, conversationHistory, walletAddress, demoPortfolio,
        forceLlmRetry, pinnedTarget, refreshTarget, signal: turn.controller.signal, onTrace,
      }));

    if (body.stream === true) {
      const encoder = new TextEncoder();
      let closed = false;
      let keepalive: ReturnType<typeof setInterval> | undefined;
      const readableStream = new ReadableStream<Uint8Array>({
        async start(controller) {
          const emit = (payload: unknown) => {
            if (closed) return;
            try {
              controller.enqueue(encoder.encode(`${JSON.stringify(payload)}\n`));
            } catch {
              closed = true;
            }
          };

          try {
            keepalive = setInterval(() => emit({ type: "keepalive" }), 15_000);
            keepalive.unref?.();
            const result = await run(step => emit({ type: "trace", step }));
            emit({ type: "result", data: result, serverNowMs: Date.now() });
          } catch (err) {
            if (!closed && !request.signal.aborted) {
              if (!turn.isDeadlineExceeded()) console.error("[whiteboard-plan] Stream failed", sanitizeUpstreamError(err));
              emit({
                type: "error",
                error: turn.isDeadlineExceeded()
                  ? "Request timed out after 50s — please retry."
                  : locale === "vi" ? "Không thể phân tích lúc này. Bảng chưa thay đổi." : "Analysis unavailable. Workspace unchanged.",
              });
            }
          } finally {
            clearInterval(keepalive);
            turn.cleanup();
            if (!closed) {
              closed = true;
              try {
                controller.close();
              } catch {
                // Stream already closed or cancelled by client
              }
            }
            release?.();
          }
        },
        cancel() {
          closed = true;
          clearInterval(keepalive);
          turn.controller.abort(new Error("Stream cancelled by client"));
          turn.cleanup();
          release?.();
        },
      });

      return new Response(readableStream, {
        headers: {
          "Content-Type": "application/x-ndjson; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Accel-Buffering": "no",
          "X-Server-Time-Ms": String(Date.now()),
        },
      });
    }

    try {
      const payload = await run();
      const serverNowMs = Date.now();
      return NextResponse.json(
        { ...payload, serverNowMs },
        { headers: { "Cache-Control": "no-store", "X-Server-Time-Ms": String(serverNowMs) } },
      );
    } catch (err) {
      if (turn.isDeadlineExceeded()) {
        return NextResponse.json(
          { error: "Request timed out after 50s — please retry." },
          { status: 504, headers: { "Cache-Control": "no-store" } }
        );
      }
      if (request.signal.aborted || turn.controller.signal.aborted) {
        return NextResponse.json(
          { error: "Request aborted by client" },
          { status: 499, headers: { "Cache-Control": "no-store" } }
        );
      }
      throw err;
    } finally {
      turn.cleanup();
      release();
    }
  } catch (err) {
    release?.();
    console.error("[whiteboard-plan] Request failed", sanitizeUpstreamError(err));
    return NextResponse.json(
      { error: "Analysis unavailable. Workspace unchanged." },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
