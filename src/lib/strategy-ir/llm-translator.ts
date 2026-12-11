import {
  parseAndNormalizeGenUiAppSpec,
  type GenUiAppSpec,
} from "@/lib/genui-engine";
import type {
  ConversationTurn,
  LlmUsageTelemetry,
  PinnedElementContext,
} from "@/lib/genui/types";
import type { SolanaPool } from "@/lib/types";
import { runAstPhysicsGuard } from "./ast-guard";
import { rehydratePatchedSpec, stripSpecForLlmPatch } from "./computed-compactor";
import { stripTrailingSlashes } from "./formula-helpers";
import { STRATEGY_IR_SYSTEM_PROMPT } from "./prompt";
import type { StrategyIR } from "./schema";
import { validateStrategyIR } from "./validator";

interface RawUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  prompt_cache_hit_tokens?: number;
  prompt_cache_miss_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number };
}

export interface LlmConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
  isThinkingDisabled?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface TranslateToIRResult {
  ir: StrategyIR | null;
  llmCallsUsed: number;
  usage: LlmUsageTelemetry | null;
  error?: string;
}

function parseUsage(raw: RawUsage | null | undefined, model: string): LlmUsageTelemetry | null {
  if (!raw || typeof raw !== "object") return null;
  const promptTokens = Math.max(0, Math.round(raw.prompt_tokens ?? 0));
  const completionTokens = Math.max(0, Math.round(raw.completion_tokens ?? 0));
  const totalTokens = Math.max(0, Math.round(raw.total_tokens ?? promptTokens + completionTokens));
  if (totalTokens === 0) return null;
  const cacheHitTokens = Math.min(
    promptTokens,
    Math.max(0, Math.round(raw.prompt_cache_hit_tokens ?? raw.prompt_tokens_details?.cached_tokens ?? 0)),
  );
  const cacheMissTokens = Math.max(0, promptTokens - cacheHitTokens);
  const estimatedCostUsd = Number(
    (
      (cacheHitTokens / 1_000_000) * 0.028 +
      (cacheMissTokens / 1_000_000) * 0.28 +
      (completionTokens / 1_000_000) * 0.42
    ).toFixed(6),
  );
  return {
    promptTokens,
    completionTokens,
    totalTokens,
    cacheHitTokens,
    cacheMissTokens,
    cacheHitRatePct: promptTokens > 0 ? Number(((cacheHitTokens / promptTokens) * 100).toFixed(1)) : 0,
    estimatedCostUsd,
    model,
  };
}

function mergeUsage(a: LlmUsageTelemetry | null, b: LlmUsageTelemetry | null): LlmUsageTelemetry | null {
  if (!b) return a;
  if (!a) return { ...b };
  const promptTokens = a.promptTokens + b.promptTokens;
  const completionTokens = a.completionTokens + b.completionTokens;
  const cacheHitTokens = a.cacheHitTokens + b.cacheHitTokens;
  const cacheMissTokens = a.cacheMissTokens + b.cacheMissTokens;
  return {
    promptTokens,
    completionTokens,
    totalTokens: a.totalTokens + b.totalTokens,
    cacheHitTokens,
    cacheMissTokens,
    cacheHitRatePct: promptTokens > 0 ? Number(((cacheHitTokens / promptTokens) * 100).toFixed(1)) : 0,
    estimatedCostUsd: Number((a.estimatedCostUsd + b.estimatedCostUsd).toFixed(6)),
    model: b.model || a.model,
  };
}

function parseJsonPayload(raw: string): unknown | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let cleaned = trimmed;
  if (cleaned.startsWith("```")) {
    const firstNl = cleaned.indexOf("\n");
    if (firstNl >= 0) cleaned = cleaned.slice(firstNl + 1);
    if (cleaned.endsWith("```")) cleaned = cleaned.slice(0, -3).trim();
  }
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

async function callJsonLlm(
  cfg: LlmConfig,
  messages: Array<{ role: "system" | "user" | "assistant"; content: string }>,
  maxTokens = 1400,
): Promise<{ content: string | null; usage: LlmUsageTelemetry | null; error?: string }> {
  const controller = new AbortController();
  const onAbort = () => controller.abort(cfg.signal?.reason ?? new Error("Aborted"));
  if (cfg.signal) {
    if (cfg.signal.aborted) return { content: null, usage: null, error: "aborted" };
    cfg.signal.addEventListener("abort", onAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(new Error("LLM timeout")), cfg.timeoutMs ?? 18_000);
  try {
    const body: Record<string, unknown> = {
      model: cfg.model,
      temperature: 0.1,
      max_tokens: maxTokens,
      response_format: { type: "json_object" },
      messages,
      ...(cfg.isThinkingDisabled ? { thinking: { type: "disabled" } } : {}),
    };
    const res = await fetch(`${stripTrailingSlashes(cfg.baseUrl)}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) {
      return { content: null, usage: null, error: `HTTP ${res.status}` };
    }
    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string | null } }>;
      usage?: RawUsage | null;
    };
    const content = json.choices?.[0]?.message?.content ?? null;
    return { content, usage: parseUsage(json.usage, cfg.model) };
  } catch (err) {
    return {
      content: null,
      usage: null,
      error: err instanceof Error ? err.message : "LLM request failed",
    };
  } finally {
    clearTimeout(timer);
    if (cfg.signal) cfg.signal.removeEventListener("abort", onAbort);
  }
}

/**
 * Translates any natural VI/EN prompt into a strictly validated `StrategyIR` in 1 LLM call
 * (retrying at most 1 time on schema or validator errors).
 */
export async function translatePromptToStrategyIR(params: {
  prompt: string;
  uiLocale: "vi" | "en";
  activeSymbol?: string;
  conversationHistory?: ConversationTurn[];
  config: LlmConfig;
}): Promise<TranslateToIRResult> {
  const { prompt, uiLocale, activeSymbol = "SOL", conversationHistory = [], config } = params;
  const recentContext = conversationHistory
    .slice(-2)
    .map((t) => `${t.role === "user" ? "User" : "Assistant"}: ${t.content.slice(0, 180)}`)
    .join("\n");

  const userContent = [
    `UI locale hint: ${uiLocale} | Active chart symbol: ${activeSymbol}`,
    ...(recentContext ? [`Recent context (ignore if new request is standalone):\n${recentContext}`] : []),
    `User prompt:\n${prompt}`,
  ].join("\n\n");

  const messages: Array<{ role: "system" | "user" | "assistant"; content: string }> = [
    { role: "system", content: STRATEGY_IR_SYSTEM_PROMPT },
    { role: "user", content: userContent },
  ];

  let totalCalls = 0;
  let totalUsage: LlmUsageTelemetry | null = null;
  let lastError = "unknown";

  for (let attempt = 0; attempt < 2; attempt += 1) {
    totalCalls += 1;
    const res = await callJsonLlm(config, messages, 1400);
    totalUsage = mergeUsage(totalUsage, res.usage);

    if (!res.content) {
      lastError = res.error ?? "empty_response";
      break;
    }

    const parsed = parseJsonPayload(res.content);
    if (!parsed) {
      lastError = "json_parse_failed";
      messages.push(
        { role: "assistant", content: res.content },
        { role: "user", content: "Invalid JSON. Emit ONLY a valid StrategyIR JSON object with no markdown." },
      );
      continue;
    }

    const validated = validateStrategyIR(parsed);
    if (validated.ok && validated.ir) {
      return { ir: validated.ir, llmCallsUsed: totalCalls, usage: totalUsage };
    }

    lastError = validated.errors.join("; ");
    messages.push(
      { role: "assistant", content: res.content },
      {
        role: "user",
        content: `Validation errors:\n- ${validated.errors.join("\n- ")}\nFix ONLY those errors and emit valid StrategyIR JSON.`,
      },
    );
  }

  return { ir: null, llmCallsUsed: totalCalls, usage: totalUsage, error: lastError };
}

/**
 * Surgical 1-call Inspect-to-Edit patcher for pinned GenUI elements.
 */
export async function patchPinnedGenUiSpecWithLlm(params: {
  prompt: string;
  currentSpec: GenUiAppSpec;
  pinnedTarget: PinnedElementContext;
  pool: SolanaPool | null;
  locale: "vi" | "en";
  config: LlmConfig;
}): Promise<{
  spec: GenUiAppSpec | null;
  reply: string;
  llmCallsUsed: number;
  usage: LlmUsageTelemetry | null;
  error?: string;
}> {
  const { prompt, currentSpec, pinnedTarget, pool, locale, config } = params;
  const compactSpec = stripSpecForLlmPatch(currentSpec);
  const sys = `You surgically edit a GenUiAppSpec JSON based on the user's pinned element request.
Preserve ALL unrelated inputs, computed vars, widgets (keep historical-backtest candles:[]), executionSteps, and executionEdges verbatim.
Never invent NaN/div0 formulas; guard divisions with safeDiv(a, max(b, 1)).
Return JSON: { "reply": "concise summary in ${locale}", "spec": <full updated GenUiAppSpec> }.`;

  const usr = `Pinned target: kind=${pinnedTarget.kind}, label="${pinnedTarget.label}"${
    pinnedTarget.inputKey ? `, inputKey=${pinnedTarget.inputKey}` : ""
  }${pinnedTarget.widgetIndex !== undefined ? `, widgetIndex=${pinnedTarget.widgetIndex}` : ""}${
    pinnedTarget.itemIndex !== undefined ? `, itemIndex=${pinnedTarget.itemIndex}` : ""
  }\nEdit request: ${prompt}\n\nCurrent GenUiAppSpec (candles stripped & auto-restored):\n${JSON.stringify(compactSpec)}`;

  const res = await callJsonLlm(
    config,
    [
      { role: "system", content: sys },
      { role: "user", content: usr },
    ],
    4096,
  );
  if (!res.content) return { spec: null, reply: "", llmCallsUsed: 1, usage: res.usage, error: res.error };
  const obj = parseJsonPayload(res.content) as { reply?: string; spec?: unknown } | null;
  if (!obj?.spec) return { spec: null, reply: "", llmCallsUsed: 1, usage: res.usage, error: "invalid_patch_json" };
  const norm = parseAndNormalizeGenUiAppSpec(obj.spec);
  if (!norm) return { spec: null, reply: "", llmCallsUsed: 1, usage: res.usage, error: "spec_normalize_failed" };
  const hydrated = rehydratePatchedSpec(norm, currentSpec);
  const ilKeys = (hydrated.computed ?? [])
    .map((c) => c.key)
    .filter((k) => k === "ilUsd" || k === "ilPct" || k.endsWith("_ilUsd") || k.endsWith("_ilPct"));
  const audit = runAstPhysicsGuard(hydrated, pool, { ilKeys });
  if (!audit.verified) {
    return { spec: null, reply: "", llmCallsUsed: 1, usage: res.usage, error: audit.issues.join("; ") };
  }
  const defaultReply = locale === "vi" ? "Đã cập nhật thành phần." : "Updated element.";
  return {
    spec: { ...hydrated, mathAudit: audit },
    reply: typeof obj.reply === "string" && obj.reply.trim() ? obj.reply.trim() : defaultReply,
    llmCallsUsed: 1,
    usage: res.usage,
  };
}
