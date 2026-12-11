import { z } from "zod";
import type {
  DetectedProtocol,
  PromptIntentContext,
  StrategyIntentKind,
} from "./prompt-parser";

/**
 * Canonical Zod schema for LLM-powered Structured Intent Extraction.
 * Replaces fragile multi-hundred-regex heuristics whenever `LLM_API_KEY` is configured,
 * while preserving deterministic regex parsing as an instant offline fallback.
 */
export const StructuredIntentSchema = z.object({
  strategyKind: z.enum([
    "composable_chain",
    "defensive_loss_budget",
    "clmm_lp_vs_hodl",
    "cross_asset_spot_vs_lp",
    "multi_branch_allocation",
    "quick_verdict",
    "multi_compare",
    "dca_ladder",
    "wallet_surgery",
    "modify_genui",
    "general_strategy",
  ]),
  confidence: z.number().min(0).max(1).default(0.8),
  capitalUsd: z.number().positive().max(100_000_000).nullable().optional(),
  principalQty: z.number().positive().max(100_000_000).nullable().optional(),
  principalSymbol: z.string().trim().max(16).nullable().optional(),
  horizonDays: z.number().positive().max(3_650).nullable().optional(),
  maxLossUsd: z.number().positive().max(100_000_000).nullable().optional(),
  stressShockPct: z.number().min(-95).max(-1).nullable().optional(),
  ltvPct: z.number().min(1).max(95).nullable().optional(),
  borrowAprPct: z.number().min(0).max(200).nullable().optional(),
  stakeApyPct: z.number().min(0).max(100).nullable().optional(),
  stakeSharePct: z.number().min(1).max(100).nullable().optional(),
  rangeLowerPct: z.number().min(1).max(95).nullable().optional(),
  rangeUpperPct: z.number().min(1).max(250).nullable().optional(),
  protocols: z
    .array(
      z.enum([
        "jito",
        "marinade",
        "blazestake",
        "kamino",
        "marginfi",
        "drift",
        "jupiter",
        "orca",
        "raydium",
        "meteora",
      ])
    )
    .max(8)
    .optional(),
  compareSymbols: z.array(z.string().trim().max(16)).max(6).optional(),
  wantsExecutionSteps: z.boolean().optional(),
});

export type StructuredIntent = z.infer<typeof StructuredIntentSchema>;

export interface StructuredIntentExtractionResult {
  source: "llm-json-schema" | "deterministic-fallback";
  intent: StructuredIntent | null;
  latencyMs: number;
}

const INTENT_CACHE_MAX = 256;
const INTENT_CACHE_TTL_MS = 10 * 60_000;
const INTENT_TIMEOUT_MS = 3_500;

const structuredIntentCache = new Map<
  string,
  { intent: StructuredIntent; expiresAt: number }
>();

const SYSTEM_PROMPT = `You are a strict Solana DeFi trading intent classifier and numeric parameter extractor.
Return ONLY a single valid JSON object matching this schema (no markdown, no prose):
{
  "strategyKind": "composable_chain" | "defensive_loss_budget" | "clmm_lp_vs_hodl" | "cross_asset_spot_vs_lp" | "multi_branch_allocation" | "quick_verdict" | "multi_compare" | "dca_ladder" | "wallet_surgery" | "modify_genui" | "general_strategy",
  "confidence": 0.0-1.0,
  "capitalUsd": number|null,
  "principalQty": number|null,
  "principalSymbol": string|null,
  "horizonDays": number|null,
  "maxLossUsd": number|null,
  "stressShockPct": negative number (-95 to -1)|null,
  "ltvPct": number|null,
  "borrowAprPct": number|null,
  "stakeApyPct": number|null,
  "stakeSharePct": number|null,
  "rangeLowerPct": number|null,
  "rangeUpperPct": number|null,
  "protocols": ["jito"|"marinade"|"blazestake"|"kamino"|"marginfi"|"drift"|"jupiter"|"orca"|"raydium"|"meteora"],
  "compareSymbols": ["SOL", ...],
  "wantsExecutionSteps": boolean
}
Rules:
- Convert weeks/months to days (2 weeks -> 14, 1 month -> 30).
- NEVER classify a defensive portfolio, max-loss budget, crash hedge, LP, or lending plan as "multi_compare" even if it compares against holding 100% SOL.
- Only use "multi_compare" for pure token-vs-token market comparison queries (e.g. "compare SOL vs JUP vs WIF").
- For split-principal DeFi chains (e.g. 60% Jito+Kamino + 40% Raydium LP), use "composable_chain" with stakeSharePct=60.`;

function normalizeCacheKey(prompt: string): string {
  return prompt.trim().toLowerCase().replace(/\s+/g, " ").slice(0, 500);
}

/**
 * Extracts structured trading intent & parameters using the configured OpenAI-compatible
 * JSON-schema LLM endpoint when `LLM_API_KEY` is available, with bounded LRU caching
 * and automatic deterministic fallback on missing key, timeout, or invalid JSON.
 */
export async function extractStructuredIntentWithLlm(
  prompt: string,
  options?: {
    apiKey?: string;
    baseUrl?: string;
    model?: string;
    timeoutMs?: number;
    skipNetwork?: boolean;
    signal?: AbortSignal;
  }
): Promise<StructuredIntentExtractionResult> {
  const startedAt = Date.now();
  const cleanPrompt = prompt.trim();
  if (!cleanPrompt || options?.skipNetwork || options?.signal?.aborted) {
    return {
      source: "deterministic-fallback",
      intent: null,
      latencyMs: 0,
    };
  }

  const apiKey = (
    options?.apiKey?.trim() ||
    process.env.LLM_API_KEY?.trim() ||
    process.env.DEEPSEEK_API_KEY?.trim() ||
    ""
  );
  if (!apiKey) {
    return {
      source: "deterministic-fallback",
      intent: null,
      latencyMs: 0,
    };
  }

  const cacheKey = normalizeCacheKey(cleanPrompt);
  const cached = structuredIntentCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    structuredIntentCache.delete(cacheKey);
    structuredIntentCache.set(cacheKey, cached);
    return {
      source: "llm-json-schema",
      intent: cached.intent,
      latencyMs: Math.max(1, Date.now() - startedAt),
    };
  }

  const baseUrl = (
    options?.baseUrl?.trim() ||
    process.env.LLM_BASE_URL?.trim() ||
    "https://api.deepseek.com/v1"
  ).replace(/\/+$/, "");
  const model = (
    options?.model?.trim() ||
    process.env.LLM_MODEL?.trim() ||
    "deepseek-chat"
  );
  const timeoutMs = options?.timeoutMs ?? INTENT_TIMEOUT_MS;

  const controller = new AbortController();
  const parentSignal = options?.signal;
  const onParentAbort = () => {
    controller.abort(parentSignal?.reason ?? new Error("Request aborted"));
  };
  if (parentSignal) {
    if (parentSignal.aborted) {
      onParentAbort();
    } else {
      parentSignal.addEventListener("abort", onParentAbort, { once: true });
    }
  }
  const timer = setTimeout(() => controller.abort(new Error("Structured intent timeout")), timeoutMs);
  try {
    if (controller.signal.aborted) {
      return {
        source: "deterministic-fallback",
        intent: null,
        latencyMs: Math.max(1, Date.now() - startedAt),
      };
    }
    const endpoint = baseUrl.endsWith("/v1")
      ? `${baseUrl}/chat/completions`
      : `${baseUrl}/v1/chat/completions`;
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0,
        max_tokens: 320,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: cleanPrompt.slice(0, 1200) },
        ],
      }),
      signal: controller.signal,
      cache: "no-store",
    });

    if (!res.ok) {
      return {
        source: "deterministic-fallback",
        intent: null,
        latencyMs: Math.max(1, Date.now() - startedAt),
      };
    }

    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string | null } }>;
    };
    const content = json.choices?.[0]?.message?.content;
    if (typeof content !== "string" || !content.trim()) {
      return {
        source: "deterministic-fallback",
        intent: null,
        latencyMs: Math.max(1, Date.now() - startedAt),
      };
    }

    const cleaned = content
      .trim()
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/i, "")
      .trim();
    const rawObj = JSON.parse(cleaned) as unknown;
    const parsed = StructuredIntentSchema.safeParse(rawObj);
    if (!parsed.success) {
      return {
        source: "deterministic-fallback",
        intent: null,
        latencyMs: Math.max(1, Date.now() - startedAt),
      };
    }

    if (structuredIntentCache.size >= INTENT_CACHE_MAX) {
      const oldest = structuredIntentCache.keys().next().value;
      if (oldest !== undefined) structuredIntentCache.delete(oldest);
    }
    structuredIntentCache.set(cacheKey, {
      intent: parsed.data,
      expiresAt: Date.now() + INTENT_CACHE_TTL_MS,
    });

    return {
      source: "llm-json-schema",
      intent: parsed.data,
      latencyMs: Math.max(1, Date.now() - startedAt),
    };
  } catch {
    return {
      source: "deterministic-fallback",
      intent: null,
      latencyMs: Math.max(1, Date.now() - startedAt),
    };
  } finally {
    clearTimeout(timer);
    parentSignal?.removeEventListener("abort", onParentAbort);
  }
}

function mapStructuredKindToIntentKind(
  kind: StructuredIntent["strategyKind"]
): StrategyIntentKind | null {
  switch (kind) {
    case "composable_chain":
      return "multi-protocol-chain";
    case "defensive_loss_budget":
      return "multi-pool-loss-budget";
    case "clmm_lp_vs_hodl":
      return "unleveraged-clmm-lp";
    case "cross_asset_spot_vs_lp":
      return "cross-asset-spot-vs-lp";
    case "multi_branch_allocation":
      return "multi-branch-allocation";
    case "quick_verdict":
      return "quick-verdict";
    case "dca_ladder":
      return "dca-ladder";
    case "wallet_surgery":
      return "wallet-surgery";
    case "modify_genui":
      return "genui-modification";
    default:
      return null;
  }
}

/**
 * Safely merges high-confidence Structured Intent JSON fields into the
 * deterministic `PromptIntentContext` (enriching missing parameters and resolving
 * ambiguous classifications without ever corrupting verified deterministic values).
 */
export function mergeStructuredIntentIntoContext(
  ctx: PromptIntentContext,
  extracted: StructuredIntent | null
): PromptIntentContext {
  if (!extracted || extracted.confidence < 0.65) return ctx;

  const nextParams = {
    ...ctx.params,
    capital: { ...ctx.params.capital },
    requestedOutputs: { ...ctx.params.requestedOutputs },
  };
  const nextOverrides = { ...ctx.overrides };
  const nextFlags = { ...ctx.flags };
  let nextPrimaryIntent = ctx.primaryIntent;
  let nextPrimarySymbol = ctx.primarySymbol;
  const nextSecondarySymbols = [...ctx.secondarySymbols];

  const USD_UNITS = new Set(["USD", "USDC", "USDT", "PYUSD", "USDY", "$"]);
  const rawPrincipalSym = extracted.principalSymbol?.trim().replace(/^\$/, "") || "";
  if (rawPrincipalSym) {
    const symUpper = rawPrincipalSym.toUpperCase();
    if (!nextPrimarySymbol && !USD_UNITS.has(symUpper) && symUpper !== "VND") {
      nextPrimarySymbol = rawPrincipalSym;
    }
  }

  const effectivePrincipalSym = rawPrincipalSym || nextPrimarySymbol || "";
  if (
    typeof extracted.principalQty === "number" &&
    extracted.principalQty > 0 &&
    effectivePrincipalSym &&
    nextParams.capital.principal === null
  ) {
    const unitUpper = effectivePrincipalSym.toUpperCase();
    if (USD_UNITS.has(unitUpper)) {
      nextParams.capital.principal = {
        amount: extracted.principalQty,
        unit: unitUpper === "$" ? "USD" : effectivePrincipalSym,
        denomination: "usd",
        role: "principal",
        clauseIndex: 0,
      };
      if (nextParams.capital.resolvedUsd === null) {
        nextParams.capital.resolvedUsd = extracted.principalQty;
      }
      if (nextOverrides.capitalUsd === undefined) {
        nextOverrides.capitalUsd = Math.round(extracted.principalQty);
      }
    } else if (unitUpper === "VND") {
      nextParams.capital.principal = {
        amount: extracted.principalQty,
        unit: "VND",
        denomination: "vnd",
        role: "principal",
        clauseIndex: 0,
      };
    } else {
      nextParams.capital.principal = {
        amount: extracted.principalQty,
        unit: effectivePrincipalSym,
        denomination: "token",
        role: "principal",
        clauseIndex: 0,
      };
    }
  }

  if (Array.isArray(extracted.compareSymbols) && extracted.compareSymbols.length > 0) {
    const seen = new Set<string>([
      ...(nextPrimarySymbol ? [nextPrimarySymbol.toUpperCase()] : []),
      ...nextSecondarySymbols.map((s) => s.toUpperCase()),
    ]);
    for (const rawSym of extracted.compareSymbols) {
      const clean = rawSym.trim().replace(/^\$/, "");
      if (!clean) continue;
      const upper = clean.toUpperCase();
      if (!nextPrimarySymbol && !USD_UNITS.has(upper) && upper !== "VND") {
        nextPrimarySymbol = clean;
        seen.add(upper);
        continue;
      }
      if (seen.has(upper)) continue;
      seen.add(upper);
      nextSecondarySymbols.push(clean);
    }
  }

  // Fill missing numeric parameters cleanly (deterministic explicit values take precedence)
  if (
    typeof extracted.horizonDays === "number" &&
    nextParams.horizonDays === null
  ) {
    nextParams.horizonDays = Math.round(extracted.horizonDays);
    nextOverrides.horizonDays = Math.round(extracted.horizonDays);
  }
  if (
    typeof extracted.maxLossUsd === "number" &&
    nextParams.capital.maxLossUsd === null
  ) {
    nextParams.capital.maxLossUsd = extracted.maxLossUsd;
    nextOverrides.maxLossUsd = extracted.maxLossUsd;
  }
  if (
    typeof extracted.stressShockPct === "number" &&
    nextParams.pointShockPct === null
  ) {
    nextParams.pointShockPct = extracted.stressShockPct;
    nextOverrides.shockPct = extracted.stressShockPct;
  }
  if (
    typeof extracted.capitalUsd === "number" &&
    nextOverrides.capitalUsd === undefined &&
    nextParams.capital.resolvedUsd === null
  ) {
    nextParams.capital.resolvedUsd = extracted.capitalUsd;
    nextOverrides.capitalUsd = extracted.capitalUsd;
  }
  const extractedProtocols = Array.isArray(extracted.protocols)
    ? extracted.protocols
    : [];
  const extractedLendingProto =
    extractedProtocols.find(
      (p): p is "marginfi" | "drift" => p === "marginfi" || p === "drift"
    ) ?? extractedProtocols.find((p): p is "kamino" => p === "kamino");
  const extractedStakingProto =
    extractedProtocols.find(
      (p): p is "marinade" | "blazestake" =>
        p === "marinade" || p === "blazestake"
    ) ?? extractedProtocols.find((p): p is "jito" => p === "jito");
  const defaultLendingProto: DetectedProtocol = extractedLendingProto ?? "kamino";
  const defaultStakingProto: DetectedProtocol =
    (extractedStakingProto as DetectedProtocol | undefined) ?? "jito";
  const defaultStakingOutputSymbol =
    extractedStakingProto === "marinade"
      ? "mSOL"
      : extractedStakingProto === "blazestake"
        ? "bSOL"
        : undefined;

  const locksUnleveraged =
    ctx.params.explicitNoLeverage === true ||
    (!ctx.flags.hasLeverageOrBorrow &&
      ctx.params.protocolSteps.some((s) => s.action === "supply"));

  if (
    !locksUnleveraged &&
    typeof extracted.ltvPct === "number" &&
    nextParams.lending?.ltvPct === undefined
  ) {
    nextParams.lending = {
      ...(nextParams.lending ?? { protocol: defaultLendingProto }),
      ...(nextParams.lending?.protocol ? {} : { protocol: defaultLendingProto }),
      ltvPct: extracted.ltvPct,
    };
    nextFlags.hasLeverageOrBorrow = true;
  }
  if (
    !locksUnleveraged &&
    typeof extracted.borrowAprPct === "number" &&
    nextParams.lending?.borrowAprPct === undefined
  ) {
    nextParams.lending = {
      ...(nextParams.lending ?? { protocol: defaultLendingProto }),
      ...(nextParams.lending?.protocol ? {} : { protocol: defaultLendingProto }),
      borrowAprPct: extracted.borrowAprPct,
    };
  }
  if (
    typeof extracted.stakeApyPct === "number" &&
    nextParams.staking?.aprPct === undefined
  ) {
    nextParams.staking = {
      ...(nextParams.staking ?? { protocol: defaultStakingProto }),
      ...(nextParams.staking?.protocol ? {} : { protocol: defaultStakingProto }),
      ...(!nextParams.staking?.outputSymbol && defaultStakingOutputSymbol
        ? { outputSymbol: defaultStakingOutputSymbol }
        : {}),
      aprPct: extracted.stakeApyPct,
    };
    nextFlags.hasLiquidStaking = true;
  }
  if (
    typeof extracted.stakeSharePct === "number" &&
    extracted.stakeSharePct < 100 &&
    nextParams.staking?.fractionPct === undefined
  ) {
    nextParams.staking = {
      ...(nextParams.staking ?? { protocol: defaultStakingProto }),
      ...(nextParams.staking?.protocol ? {} : { protocol: defaultStakingProto }),
      ...(!nextParams.staking?.outputSymbol && defaultStakingOutputSymbol
        ? { outputSymbol: defaultStakingOutputSymbol }
        : {}),
      fractionPct: extracted.stakeSharePct,
    };
    nextFlags.hasLiquidStaking = true;
  }
  if (typeof extracted.rangeLowerPct === "number" && !nextParams.lpRange) {
    const upper = extracted.rangeUpperPct ?? extracted.rangeLowerPct;
    nextParams.lpRange = {
      lowerPct: extracted.rangeLowerPct,
      upperPct: upper,
      symmetric: Math.abs(extracted.rangeLowerPct - upper) < 0.5,
    };
    nextParams.lpRangeLowerPct = extracted.rangeLowerPct;
    nextParams.lpRangeUpperPct = upper;
    nextFlags.hasClmmLp = true;
  }
  if (extracted.wantsExecutionSteps) {
    nextParams.requestedOutputs.executionPipeline = true;
    nextFlags.hasMultiStepExecution = true;
  }

  // Enrich venue protocols if LLM detected explicit LP DEX, Marginfi/Drift lending, or Marinade/BlazeStake staking
  if (extractedProtocols.length > 0) {
    const lpDex = extractedProtocols.find(
      (p): p is "orca" | "raydium" | "meteora" =>
        p === "orca" || p === "raydium" || p === "meteora"
    );
    if (lpDex && !nextParams.lp?.protocol) {
      nextParams.lp = { ...(nextParams.lp ?? { protocol: lpDex }), protocol: lpDex };
      nextFlags.hasClmmLp = true;
    }

    if (
      !locksUnleveraged &&
      extractedLendingProto &&
      !nextParams.lending?.protocol &&
      (extractedLendingProto === "marginfi" ||
        extractedLendingProto === "drift" ||
        nextParams.lending !== null)
    ) {
      nextParams.lending = {
        ...(nextParams.lending ?? { protocol: extractedLendingProto }),
        protocol: extractedLendingProto,
      };
      nextFlags.hasLeverageOrBorrow = true;
    }

    if (
      extractedStakingProto &&
      !nextParams.staking?.protocol &&
      (extractedStakingProto === "marinade" ||
        extractedStakingProto === "blazestake" ||
        nextParams.staking !== null)
    ) {
      const stakingProto = extractedStakingProto as DetectedProtocol;
      nextParams.staking = {
        ...(nextParams.staking ?? { protocol: stakingProto }),
        protocol: stakingProto,
        ...(!nextParams.staking?.outputSymbol && defaultStakingOutputSymbol
          ? { outputSymbol: defaultStakingOutputSymbol }
          : {}),
      };
      nextFlags.hasLiquidStaking = true;
    }
  }

  // Upgrade ambiguous "general-analysis" deterministic classification cleanly
  if (ctx.primaryIntent === "general-analysis") {
    const mapped = mapStructuredKindToIntentKind(extracted.strategyKind);
    if (mapped && !(locksUnleveraged && mapped === "leveraged-borrow")) {
      nextPrimaryIntent = mapped;
      if (mapped === "unleveraged-clmm-lp") {
        nextFlags.isPureUnleveragedClmmLp = true;
        nextFlags.hasClmmLp = true;
      } else if (mapped === "multi-protocol-chain") {
        nextFlags.isSequentialChain = true;
      }
    }
  }

  return {
    ...ctx,
    primaryIntent: nextPrimaryIntent,
    primarySymbol: nextPrimarySymbol,
    secondarySymbols: nextSecondarySymbols,
    params: nextParams,
    overrides: nextOverrides,
    flags: nextFlags,
  };
}

export function clearStructuredIntentCacheForTest(): void {
  structuredIntentCache.clear();
}
