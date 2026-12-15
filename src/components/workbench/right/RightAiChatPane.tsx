"use client";

import { parseServerClock, registerVerifiedPlanClockSkew } from "@/lib/clock-skew";
import { plannerContext, plannerContextChanged, selectedSimulation } from "@/lib/genui/planner-context";
import { budgetPrompt, chainPrompt, followUpQuestions, walletAuditPrompt } from "@/lib/genui/assistant-starters";
import { lpReplayPrompt } from "@/lib/genui/replay-starter";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowUp,
  ArrowUpRight,
  ChartNoAxesCombined,
  GitFork,
  Layers,
  Wallet,
  CheckCircle2,
  ChevronDown,
  Loader2,
  MessageSquare,
  Plus,
  RotateCcw,
  Square,
} from "lucide-react";
import { PoolDiscovery } from "./PoolDiscovery";
import { toast } from "sonner";
import type { PoolPreset, SolanaPool } from "@/lib/types";
import type { GenUiMathAudit } from "@/lib/genui-engine";
import {
  detectDirectShockRowTarget,
  fromPinnedElementContext,
  GENUI_LOCAL_PATCH_EVENT,
  groundShockRowUpdateReply,
  tryApplyLocalGenUiPatch,
  type GenUiLocalPatchEventDetail,
  type PinnedGenUiTarget,
} from "@/lib/genui/element-patch";
import type {
  FallbackNotice,
  LlmUsageTelemetry,
  PinnedElementContext,
  RefreshPlanTarget,
} from "@/lib/genui/types";
import type {
  PreTradeCheckItem,
  PreTradeVerdictSummary,
} from "@/lib/solana-onchain";
import {
  buildDemoWalletPortfolioSnapshot,
  shortenSolanaAddress,
} from "@/lib/solana-wallet-client";
import type { AgentToolStep, WhiteboardGraphState } from "@/whiteboard/types";
import {
  detectInstantCommandFromNaturalPrompt,
  parseSlashCommand,
  type ParsedSlashCommand,
} from "@/lib/commands";
import { useLanguage } from "@/lib/i18n";
import { demoUnderlyingMint } from "@/lib/demo/positions";
import { getMintTickSnapshot } from "@/lib/live-tick-hub";
import { useWorkbenchStore } from "@/store/workbenchStore";
import { PanelState } from "@/components/ui/PanelState";

const HARNESS_SESSION_STORAGE_KEY = "daneon_harness_session_v1";
const AI_CHAT_TURNS_STORAGE_KEY = "daneon_ai_chat_turns_v1";

const GENUI_MODIFICATION_PROMPT_RE =
  /thêm\s+(thanh\s+trượt|cột|biến|cảnh\s+báo|kịch\s+bản|biểu\s+đồ|chỉ\s+số|kpi|dòng|slider)|chỉnh\s+sửa|sửa\b|cập\s+nhật|đổi\s+(tỷ\s+lệ|công\s+thức|mặc\s+định|sang)|\b(add\s+(slider|input|column|alert|scenario|chart|kpi|variable)|update|modify|edit|evolve)\b/i;

function isGenUiModificationPrompt(prompt: string): boolean {
  return GENUI_MODIFICATION_PROMPT_RE.test(prompt);
}

export const CHAT_SEMANTIC_KEY_LABELS: Record<string, { vi: string; en: string }> = {
  lprange: { vi: "Khung LP", en: "LP Range" },
  horizondays: { vi: "Kỳ hạn", en: "Horizon" },
  stoplosspct: { vi: "Cắt lỗ", en: "Stop Loss" },
  takeprofitpct: { vi: "Chốt lời", en: "Take Profit" },
  capital: { vi: "Vốn", en: "Capital" },
  shocktablerange: { vi: "Bảng sốc giá", en: "Shock Table Range" },
  shocktable: { vi: "Bảng sốc giá", en: "Shock Table" },
  executionsteps: { vi: "Các bước thực thi", en: "Execution Steps" },
  stakingapr: { vi: "Lãi Staking", en: "Staking APR" },
  ltvpct: { vi: "Tỷ lệ LTV", en: "LTV Ratio" },
  borrowapr: { vi: "Lãi vay", en: "Borrow APR" },
  swapsharepct: { vi: "Tỷ lệ hoán đổi", en: "Swap Share" },
  liquidationprice: { vi: "Giá thanh lý", en: "Liquidation Price" },
  netpnl: { vi: "Lãi/Lỗ ròng", en: "Net PnL" },
  reservebuffer: { vi: "Dự phòng USDC", en: "USDC Reserve" },
  allocationsplit: { vi: "Tỷ trọng phân bổ nhánh", en: "Branch Allocation Split" },
  branchallocations: { vi: "Phân bổ các nhánh", en: "Branch Allocations" },
  historicalbacktest: { vi: "Backtest 90 ngày", en: "90d Backtest" },
  backtest: { vi: "Backtest 90 ngày", en: "90d Backtest" },
};

export function humanizeChatSemanticItem(raw: string, locale: "vi" | "en"): string {
  const trimmed = raw.trim();
  if (!trimmed) return trimmed;
  if (/^asset:/i.test(trimmed)) {
    const sym = trimmed.slice(6).trim();
    return locale === "vi" ? `Tài sản ${sym}` : `Asset ${sym}`;
  }
  const match = /^([a-zA-Z0-9_]+)(\s*\((.*)\))?$/.exec(trimmed);
  if (!match) return trimmed;
  const rawKey = match[1];
  const mapped = CHAT_SEMANTIC_KEY_LABELS[rawKey.toLowerCase()];
  const label = mapped
    ? locale === "vi"
      ? mapped.vi
      : mapped.en
    : rawKey
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .replace(/_/g, " ")
        .replace(/^\w/, (c) => c.toUpperCase());
  if (!match[2]) return label;
  let detail = match[3].trim();
  if (locale === "vi") {
    detail = detail
      .replace(/^(\d+(?:\.\d+)?)d$/i, "$1 ngày")
      .replace(/expected\s*>=\s*(\d+),\s*got\s*(\d+)/i, "cần ≥ $1, hiện có $2")
      .replace(/expected\s*(\d+),\s*got\s*(\d+)/i, "cần $1, hiện có $2")
      .replace(/\b(\d+)\s*legs?\b/i, "$1 nhánh");
  }
  return `${label} (${detail})`;
}

export function humanizeFallbackReason(reason: string | undefined, locale: "vi" | "en"): string | null {
  if (!reason) return null;
  const key = reason.trim().toLowerCase().replace(/-/g, "_");
  const isVi = locale === "vi";
  if (key === "deterministic_fast_path") {
    return null;
  }
  if (key.startsWith("intent_")) return isVi ? "Bản dịch sai ràng buộc." : "Constraint mismatch.";
  if (key === "no_api_key") return isVi ? "Chế độ cục bộ" : "Local mode";
  if (key === "rate_limit") return isVi ? "AI đang bị giới hạn lượt gọi." : "AI rate limit reached.";
  if (key === "timeout") return isVi ? "AI phản hồi quá chậm." : "AI timed out.";
  return isVi ? "Không nhận được kết quả AI hợp lệ." : "No valid AI response.";
}

export type HarnessMathAudit = GenUiMathAudit;

export interface WhiteboardPlanResponse {
  reply: string;
  toolTrace: AgentToolStep[];
  newlyAddedNodeIds?: string[];
  nextGraph: WhiteboardGraphState;
  action?: string;
  updatedNodeId?: string;
  suggestedPreset?: PoolPreset;
  filterQuery?: string;
  plannerSource: "llm" | "local";
  sessionId?: string;
  llmCallsUsed?: number;
  llmUsage?: LlmUsageTelemetry | null;
  mathAudit?: HarnessMathAudit | null;
  verdictChecklist?: PreTradeVerdictSummary | null;
  fallbackNotice?: FallbackNotice | null;
}

interface PlannerTurn {
  id: string;
  role: "user" | "assistant";
  text: string;
  textVi?: string;
  textEn?: string;
  sourcePrompt?: string;
  pinnedTarget?: PinnedElementContext | null;
  toolTrace?: AgentToolStep[];
  plannerSource?: "llm" | "local";
  newlyAddedCount?: number;
  sessionId?: string;
  llmCallsUsed?: number;
  llmUsage?: LlmUsageTelemetry | null;
  mathAudit?: HarnessMathAudit | null;
  verdictChecklist?: PreTradeVerdictSummary | null;
  fallbackNotice?: FallbackNotice | null;
  timestamp: string;
}

function isLlmUsageTelemetry(val: unknown): val is LlmUsageTelemetry {
  if (!val || typeof val !== "object") return false;
  const r = val as Record<string, unknown>;
  return (
    typeof r.promptTokens === "number" &&
    typeof r.completionTokens === "number" &&
    typeof r.totalTokens === "number" &&
    typeof r.cacheHitTokens === "number" &&
    typeof r.cacheMissTokens === "number" &&
    typeof r.cacheHitRatePct === "number" &&
    (r.estimatedCostUsd === null || typeof r.estimatedCostUsd === "number") &&
    typeof r.model === "string"
  );
}

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`;
  return String(Math.round(tokens));
}

function isFallbackNotice(val: unknown): val is FallbackNotice {
  if (!val || typeof val !== "object") return false;
  const r = val as Record<string, unknown>;
  return (
    typeof r.isFallback === "boolean" &&
    (r.tier === "llm" ||
      r.tier === "composable-fallback" ||
      r.tier === "preset-fallback" ||
      r.tier === "generic-fallback")
  );
}

function isPreTradeVerdictSummary(val: unknown): val is PreTradeVerdictSummary {
  if (!val || typeof val !== "object") return false;
  const r = val as Record<string, unknown>;
  return (
    (r.level === "safe" || r.level === "caution" || r.level === "danger") &&
    typeof r.passedCount === "number" &&
    typeof r.failedCount === "number" &&
    typeof r.totalCount === "number" &&
    Array.isArray(r.checks)
  );
}

function isHarnessMathAudit(val: unknown): val is HarnessMathAudit {
  if (!val || typeof val !== "object") return false;
  const r = val as Record<string, unknown>;
  return (
    typeof r.verified === "boolean" &&
    typeof r.checksPassed === "number" &&
    typeof r.checksTotal === "number"
  );
}

function createUniqueTurnId(prefix: "u" | "a", seq: number): string {
  return `${prefix}-${Date.now().toString(36)}-${seq}`;
}

function extractMathAuditFromPayload(
  payload: Partial<WhiteboardPlanResponse>
): HarnessMathAudit | null {
  if (payload.mathAudit === null) {
    return null;
  }
  if (isHarnessMathAudit(payload.mathAudit)) {
    return payload.mathAudit;
  }
  const newlyAdded = Array.isArray(payload.newlyAddedNodeIds)
    ? payload.newlyAddedNodeIds.filter(
        (id): id is string => typeof id === "string" && id.trim().length > 0
      )
    : [];
  if (newlyAdded.length === 0) {
    return null;
  }
  const idSet = new Set(newlyAdded);
  const nodes = payload.nextGraph?.nodes;
  if (Array.isArray(nodes)) {
    for (let i = nodes.length - 1; i >= 0; i--) {
      const node = nodes[i];
      if (!node || !idSet.has(node.id)) continue;
      const app = node.genUiApp as
        | (Record<string, unknown> & { mathAudit?: unknown })
        | undefined;
      if (app && isHarnessMathAudit(app.mathAudit)) {
        return app.mathAudit;
      }
    }
  }
  return null;
}

function formatToolPillLabel(
  step: AgentToolStep,
  isVi: boolean,
  coingeckoModeLabel: string
): string {
  const tool = (step.tool || "").toLowerCase();
  const label = (step.label || "").trim();
  if (tool.includes("scan_multi_pool")) {
    return isVi ? "Quét đa Pool" : "Multi-Pool Scan";
  }
  if (tool.includes("audit_wallet_surgery")) {
    return isVi ? "Kiểm toán Ví" : "Wallet Audit";
  }
  if (tool.includes("ohlcv")) {
    return isVi ? "Nến 90 ngày" : "90d OHLCV";
  }
  if (tool.includes("compute_quant_math") || tool.includes("quant")) {
    return isVi ? "Tính toán định lượng" : "Quant Math";
  }
  if (tool.includes("verify_formula") || tool.includes("math_verifier")) {
    return isVi ? "Kiểm định công thức" : "Formula Check";
  }
  if (tool.includes("coingecko") || tool.includes("pool") || tool.includes("market")) {
    if (coingeckoModeLabel === "Offline snapshot") {
      return isVi ? "Dữ liệu dự phòng" : "Offline snapshot";
    }
    return coingeckoModeLabel;
  }
  if (tool.includes("solana") || tool.includes("token") || tool.includes("wallet")) {
    return "Solana RPC";
  }
  if (tool.includes("jupiter") || tool.includes("swap")) {
    return isVi ? "Báo giá Jupiter" : "Jupiter quote";
  }
  return label || step.tool;
}

function getUniqueToolPills(
  steps: AgentToolStep[],
  isVi: boolean,
  coingeckoModeLabel: string
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const step of steps) {
    if (step.status !== "done") continue;
    const label = formatToolPillLabel(step, isVi, coingeckoModeLabel);
    if (label && !seen.has(label)) {
      seen.add(label);
      out.push(label);
    }
  }
  return out;
}

export interface RightAiChatPaneProps {
  onExplorePool: (pool: SolanaPool) => void;
  visible: boolean;
  graph: WhiteboardGraphState;
  activePoolAddress: string;
  walletAddress?: string | null;
  externalPromptRequest?: {
    text: string;
    seq: number;
    refreshTarget?: import("@/lib/genui/types").RefreshPlanTarget | null;
  } | null;
  externalPrompt?: {
    id: number;
    text: string;
    pinnedTarget?: PinnedElementContext | null;
  } | null;
  prefillPrompt?: { id: number; text: string } | null;
  clearRequestSeq?: number;
  onTurnsCountChange?: (count: number) => void;
  onPlanApplied: (
    result: WhiteboardPlanResponse,
    prompt: string,
    refreshTarget?: RefreshPlanTarget | null
  ) => void;
  onRunSlashCommand?: (cmd: ParsedSlashCommand) => string | boolean | void;
  onRunningChange?: (running: boolean) => void;
}

function upsertToolStep(
  steps: AgentToolStep[],
  incoming: AgentToolStep
): AgentToolStep[] {
  const idx = steps.findIndex((s) => s.id === incoming.id);
  if (idx === -1) return [...steps, incoming];
  const next = [...steps];
  next[idx] = { ...next[idx], ...incoming };
  return next;
}

export function RightAiChatPane({
  onExplorePool,
  visible,
  graph,
  activePoolAddress,
  walletAddress = null,
  externalPromptRequest,
  externalPrompt,
  prefillPrompt,
  clearRequestSeq = 0,
  onTurnsCountChange,
  onPlanApplied,
  onRunSlashCommand,
  onRunningChange,
}: RightAiChatPaneProps) {
  const { locale, t } = useLanguage();
  const pools = useWorkbenchStore((s) => s.pools);
  const selectedId = useWorkbenchStore(s => s.selectedNodeId);
  const simulation = selectedSimulation(graph.nodes, selectedId)?.genUiApp;
  const questions = simulation?.specId?.startsWith("sim_") && simulation.strategySource
    ? followUpQuestions(simulation.strategySource.ir, locale === "vi") : [];
  const coingeckoModeLabel = useWorkbenchStore((s) => s.coingeckoModeLabel);
  const [input, setInput] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [turns, setTurns] = useState<PlannerTurn[]>([]);
  const [activeTraceSteps, setActiveTraceSteps] = useState<AgentToolStep[]>([]);
  const [sessionId, setSessionId] = useState<string>("");
  const [sessionMenuOpen, setSessionMenuOpen] = useState(false);
  const sessionMenuRef = useRef<HTMLDivElement | null>(null);

  const submittingRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const requestIdRef = useRef(0);
  const turnSeqRef = useRef(0);
  const lastExternalReqSeqRef = useRef(0);
  const lastExternalIdRef = useRef(0);
  const lastPrefillIdRef = useRef(0);
  const lastClearSeqRef = useRef(clearRequestSeq);
  const feedRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  // Latest-prop refs so submitPrompt stays referentially stable
  const activePoolRef = useRef(activePoolAddress);
  const walletAddressRef = useRef(walletAddress);
  const localeRef = useRef(locale);
  const sessionIdRef = useRef(sessionId);
  const onPlanAppliedRef = useRef(onPlanApplied);
  const onRunSlashCommandRef = useRef(onRunSlashCommand);
  const onRunningChangeRef = useRef(onRunningChange);
  const onTurnsCountChangeRef = useRef(onTurnsCountChange);

  useLayoutEffect(() => {
    localeRef.current = locale;
  }, [locale]);

  useEffect(() => {
    activePoolRef.current = activePoolAddress;
    walletAddressRef.current = walletAddress;
    localeRef.current = locale;
    sessionIdRef.current = sessionId;
    onPlanAppliedRef.current = onPlanApplied;
    onRunSlashCommandRef.current = onRunSlashCommand;
    onRunningChangeRef.current = onRunningChange;
    onTurnsCountChangeRef.current = onTurnsCountChange;
  });

  useEffect(() => {
    onTurnsCountChangeRef.current?.(turns.length);
  }, [turns.length]);

  // Hydrate persistent Agent Harness sessionId & recent AI chat turns asynchronously (SSR-safe)
  const hydratedChatRef = useRef(false);
  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled) return;
      try {
        const stored = window.sessionStorage.getItem(HARNESS_SESSION_STORAGE_KEY);
        if (stored && stored.trim()) {
          const clean = stored.trim();
          sessionIdRef.current = clean;
          setSessionId(clean);
        }
      } catch {
        // Ignore sessionStorage restrictions
      }
      try {
        const rawTurns = window.sessionStorage.getItem(AI_CHAT_TURNS_STORAGE_KEY);
        if (rawTurns) {
          const parsed = JSON.parse(rawTurns);
          if (Array.isArray(parsed)) {
            const validTurns = parsed.filter(
              (item): item is PlannerTurn =>
                Boolean(item) &&
                typeof item === "object" &&
                typeof item.id === "string" &&
                (item.role === "user" || item.role === "assistant") &&
                typeof item.text === "string" &&
                typeof item.timestamp === "string"
            );
            const seenTurnIds = new Set<string>();
            const dedupedTurns: PlannerTurn[] = [];
            let maxSeq = 0;
            for (const item of validTurns) {
              if (seenTurnIds.has(item.id)) continue;
              seenTurnIds.add(item.id);
              dedupedTurns.push(item);
              const tailMatch = item.id.match(/(\d+)$/);
              if (tailMatch) {
                const n = Number(tailMatch[1]);
                if (Number.isFinite(n) && n > maxSeq) maxSeq = n;
              }
            }
            if (dedupedTurns.length > 0) {
              turnSeqRef.current = Math.max(maxSeq, dedupedTurns.length) + 10;
              setTurns(dedupedTurns.slice(-16));
            }
          }
        }
      } catch {
        // Ignore sessionStorage restrictions
      }
      hydratedChatRef.current = true;
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Persist AI chat turns to sessionStorage so reload never wipes active conversation
  useEffect(() => {
    if (!hydratedChatRef.current) return;
    try {
      if (turns.length === 0) {
        window.sessionStorage.removeItem(AI_CHAT_TURNS_STORAGE_KEY);
      } else {
        window.sessionStorage.setItem(
          AI_CHAT_TURNS_STORAGE_KEY,
          JSON.stringify(turns.slice(-16))
        );
      }
    } catch {
      // Ignore storage quota errors
    }
  }, [turns]);

  const persistSessionId = useCallback((nextId: string) => {
    const clean = nextId.trim();
    sessionIdRef.current = clean;
    setSessionId(clean);
    try {
      if (clean) {
        window.sessionStorage.setItem(HARNESS_SESSION_STORAGE_KEY, clean);
      } else {
        window.sessionStorage.removeItem(HARNESS_SESSION_STORAGE_KEY);
      }
    } catch {
      // Ignore storage errors
    }
  }, []);

  const cancelActiveRequest = useCallback(() => {
    requestIdRef.current += 1;
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    if (submittingRef.current) {
      submittingRef.current = false;
      setSubmitting(false);
      setActiveTraceSteps([]);
      onRunningChangeRef.current?.(false);
    }
  }, []);

  useEffect(() => {
    return () => {
      requestIdRef.current += 1;
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
      if (submittingRef.current) {
        submittingRef.current = false;
        onRunningChangeRef.current?.(false);
      }
    };
  }, []);

  const resetChatAndSession = useCallback(() => {
    cancelActiveRequest();
    setTurns([]);
    setErrorMsg(null);
    setSessionMenuOpen(false);
    persistSessionId("");
  }, [cancelActiveRequest, persistSessionId, setErrorMsg]);

  useEffect(() => {
    if (!sessionMenuOpen) return;
    const handleOutside = (event: MouseEvent) => {
      if (
        sessionMenuRef.current &&
        event.target instanceof Node &&
        !sessionMenuRef.current.contains(event.target)
      ) {
        setSessionMenuOpen(false);
      }
    };
    const handleEsc = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSessionMenuOpen(false);
    };
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleEsc);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleEsc);
    };
  }, [sessionMenuOpen]);

  const sessionDisplayLabel = useMemo(() => {
    const firstUserTurn = turns.find((item) => item.role === "user");
    const raw = (firstUserTurn?.text ?? "").replace(/\s+/g, " ").trim();
    if (!raw) return t("Phiên mới", "New session");
    return raw.length > 36 ? `${raw.slice(0, 35).trimEnd()}…` : raw;
  }, [turns, t]);

  useEffect(() => {
    const feed = feedRef.current;
    if (!visible || !feed) return;
    if (turns.length === 0 && activeTraceSteps.length === 0) {
      feed.scrollTop = 0;
      return;
    }
    // scrollIntoView can also pan the workspace while the mobile drawer slides away.
    feed.scrollTo({ top: feed.scrollHeight, behavior: "smooth" });
  }, [turns, activeTraceSteps, visible]);

  // Reflect 0ms Inspect-to-Edit local patches from GenUiPanel in the chat feed
  // with exact grounded confirmation metrics (e.g. newly added shock rows).
  useEffect(() => {
    const handleLocalPatchEvent = (event: Event) => {
      const detail = (event as CustomEvent<GenUiLocalPatchEventDetail>).detail;
      if (!detail || typeof detail.prompt !== "string") return;
      const summaryVi =
        typeof detail.summaryVi === "string" ? detail.summaryVi.trim() : "";
      const summaryEn =
        typeof detail.summaryEn === "string" ? detail.summaryEn.trim() : "";
      if (!summaryVi && !summaryEn) return;

      const isViNow = localeRef.current === "vi";
      const nowTime = new Date().toLocaleTimeString(
        isViNow ? "vi-VN" : "en-US",
        {
          hour: "2-digit",
          minute: "2-digit",
        }
      );
      turnSeqRef.current += 1;
      const uTurn: PlannerTurn = {
        id: createUniqueTurnId("u", turnSeqRef.current),
        role: "user",
        text: detail.prompt,
        timestamp: nowTime,
      };
      turnSeqRef.current += 1;
      const aTurn: PlannerTurn = {
        id: createUniqueTurnId("a", turnSeqRef.current),
        role: "assistant",
        text: isViNow ? (summaryVi || summaryEn) : (summaryEn || summaryVi),
        ...(summaryVi ? { textVi: summaryVi } : {}),
        ...(summaryEn ? { textEn: summaryEn } : {}),
        plannerSource: "local",
        mathAudit: isHarnessMathAudit(detail.mathAudit) ? detail.mathAudit : null,
        timestamp: nowTime,
      };
      setTurns((prev) => [...prev.slice(-14), uTurn, aTurn]);
    };
    window.addEventListener(GENUI_LOCAL_PATCH_EVENT, handleLocalPatchEvent);
    return () => {
      window.removeEventListener(GENUI_LOCAL_PATCH_EVENT, handleLocalPatchEvent);
    };
  }, []);

  const submitPrompt = useCallback(
    async (
      rawPrompt: string,
      options?: {
        forceLlmRetry?: boolean;
        pinnedTarget?: PinnedElementContext | null;
        refreshTarget?: import("@/lib/genui/types").RefreshPlanTarget | null;
      }
    ) => {
      const prompt = rawPrompt.trim();
      if (!prompt) return;
      const forceLlmRetry = options?.forceLlmRetry === true;
      const pinnedTarget = options?.pinnedTarget ?? null;
      const refreshTarget = options?.refreshTarget ?? null;

    // Zero-latency (<25ms) instant fast-path for explicit "/" slash commands & non-GenUI quick compare/whale prompts.
    // Never hijack Micro-App edit/evolution prompts or pinned surgical edits when an active genui-app node exists on the board.
    const storeSnap = useWorkbenchStore.getState();
    const hasActiveGenUi = storeSnap.graph.nodes.some(
      (n) => n.kind === "genui-app"
    );
    const isGenUiEdit = hasActiveGenUi && isGenUiModificationPrompt(prompt);
    const instantCmd = pinnedTarget || refreshTarget
      ? null
      : (parseSlashCommand(prompt) ??
          (isGenUiEdit ? null : detectInstantCommandFromNaturalPrompt(prompt)));
    if (instantCmd && onRunSlashCommandRef.current) {
      cancelActiveRequest();
      setErrorMsg(null);
      setInput("");
      if (instantCmd.kind === "reset") {
        persistSessionId("");
      }
      const nowTime = new Date().toLocaleTimeString(
        localeRef.current === "vi" ? "vi-VN" : "en-US",
        {
          hour: "2-digit",
          minute: "2-digit",
        }
      );
      turnSeqRef.current += 1;
      const uTurn: PlannerTurn = {
        id: createUniqueTurnId("u", turnSeqRef.current),
        role: "user",
        text: prompt,
        timestamp: nowTime,
      };
      const outcome = onRunSlashCommandRef.current(instantCmd);
      const replyVi =
        instantCmd.kind === "compare"
          ? instantCmd.preset === "ai-meme"
            ? "Đã mở ngay bảng so sánh Top 3 Memecoin hệ AI Solana."
            : instantCmd.preset === "rwa"
              ? "Đã mở bảng so sánh Top 3 tài sản RWA Solana."
              : `Đã mở so sánh ${instantCmd.symbols.join(" · ") || "Top Solana"}.`
          : instantCmd.kind === "whale"
            ? `Đã mở phân tích Cá voi & Nến đột biến ${instantCmd.symbol || "hiện tại"}.`
            : instantCmd.kind === "save"
              ? `Đã lưu workspace "${instantCmd.name}".`
              : instantCmd.kind === "load"
                ? `Đã mở workspace "${instantCmd.name}".`
                : "Đã đặt lại bố cục SOL/USDC mặc định.";
      const replyEn =
        instantCmd.kind === "compare"
          ? instantCmd.preset === "ai-meme"
            ? "Opened Top 3 Solana AI meme comparison."
            : instantCmd.preset === "rwa"
              ? "Opened Top 3 Solana RWA comparison."
              : `Opened comparison for ${instantCmd.symbols.join(" · ") || "Top Solana"}.`
          : instantCmd.kind === "whale"
            ? `Opened Whale & Catalyst analysis for ${instantCmd.symbol || "active pool"}.`
            : instantCmd.kind === "save"
              ? `Saved workspace "${instantCmd.name}".`
              : instantCmd.kind === "load"
                ? `Loaded workspace "${instantCmd.name}".`
                : "Reset layout to default SOL/USDC terminal.";
      const isVi = localeRef.current === "vi";
      const fallbackReply = isVi ? replyVi : replyEn;

      turnSeqRef.current += 1;
      const aTurn: PlannerTurn = {
        id: createUniqueTurnId("a", turnSeqRef.current),
        role: "assistant",
        ...(typeof outcome === "string" && outcome.trim().length > 0
          ? { text: outcome }
          : { text: fallbackReply, textVi: replyVi, textEn: replyEn }),
        plannerSource: "local",
        timestamp: nowTime,
      };
      setTurns((prev) => [...prev.slice(-14), uTurn, aTurn]);
      return;
    }

    // Zero-latency 0ms local patch fast-path for unambiguous direct shock-row edits
    // on an active GenUI Micro-App (e.g. "thêm dòng sốc -55%", "add -35% shock row"),
    // returning exact computed values for the newly added shock row.
    if (!forceLlmRetry && !refreshTarget && hasActiveGenUi && pinnedTarget?.kind !== "execution-step") {
      const targetNode = selectedSimulation(storeSnap.graph.nodes, pinnedTarget?.nodeId ?? storeSnap.selectedNodeId);

      if (targetNode?.genUiApp) {
        const isViNow = localeRef.current === "vi";
        const localTarget: PinnedGenUiTarget | null = pinnedTarget
          ? fromPinnedElementContext(pinnedTarget)
          : detectDirectShockRowTarget(targetNode.genUiApp, prompt, isViNow);

        if (localTarget) {
          const basePool: SolanaPool | null =
            (targetNode.poolAddress
              ? storeSnap.pools.find((p) => p.address === targetNode.poolAddress)
              : undefined) ??
            (activePoolRef.current
              ? storeSnap.pools.find((p) => p.address === activePoolRef.current)
              : undefined) ??
            storeSnap.pools[0] ??
            null;
          const liveTick = basePool?.baseMint
            ? getMintTickSnapshot(basePool.baseMint)
            : null;
          const targetPool: SolanaPool | null =
            basePool &&
            liveTick &&
            liveTick.priceUsd !== null &&
            liveTick.priceUsd > 0 &&
            !(
              typeof targetNode.genUiApp.evaluatedSpotPriceUsd === "number" &&
              targetNode.genUiApp.evaluatedSpotPriceUsd > 0
            )
              ? { ...basePool, priceUsd: liveTick.priceUsd }
              : basePool;

          const localPatched = tryApplyLocalGenUiPatch(
            targetNode.genUiApp,
            localTarget,
            prompt,
            targetPool,
            isViNow,
            targetNode.genUiValues
          );
          if (localPatched.applied) {
            cancelActiveRequest();
            setErrorMsg(null);
            setInput("");
            const nowTime = new Date().toLocaleTimeString(
              isViNow ? "vi-VN" : "en-US",
              {
                hour: "2-digit",
                minute: "2-digit",
              }
            );
            const nextGraph: WhiteboardGraphState = {
              ...storeSnap.graph,
              nodes: storeSnap.graph.nodes.map((n) =>
                n.id === targetNode.id
                  ? { ...n, genUiApp: localPatched.nextSpec }
                  : n
              ),
            };
            const summaryVi = localPatched.summaryVi ?? localPatched.summary;
            const summaryEn = localPatched.summaryEn ?? localPatched.summary;
            const replyText = isViNow ? summaryVi : summaryEn;
            const localResult: WhiteboardPlanResponse = {
              reply: replyText,
              toolTrace: [],
              newlyAddedNodeIds: [],
              updatedNodeId: targetNode.id,
              nextGraph,
              action: "update_genui",
              plannerSource: "local",
              mathAudit: localPatched.nextSpec.mathAudit ?? null,
              fallbackNotice: null,
            };
            onPlanAppliedRef.current(localResult, prompt);
            turnSeqRef.current += 1;
            const uTurn: PlannerTurn = {
              id: createUniqueTurnId("u", turnSeqRef.current),
              role: "user",
              text: prompt,
              timestamp: nowTime,
            };
            turnSeqRef.current += 1;
            const aTurn: PlannerTurn = {
              id: createUniqueTurnId("a", turnSeqRef.current),
              role: "assistant",
              text: replyText,
              textVi: summaryVi,
              textEn: summaryEn,
              sourcePrompt: prompt,
              ...(pinnedTarget ? { pinnedTarget } : {}),
              plannerSource: "local",
              newlyAddedCount: 1,
              mathAudit: localPatched.nextSpec.mathAudit ?? null,
              timestamp: nowTime,
            };
            setTurns((prev) => [...prev.slice(-14), uTurn, aTurn]);
            return;
          }
        }
      }
    }

    // Abort any superseded in-flight stream before starting the new request
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const requestId = ++requestIdRef.current;

    submittingRef.current = true;
    setSubmitting(true);
    onRunningChangeRef.current?.(true);
    setErrorMsg(null);
    setInput("");
    setActiveTraceSteps([]);

    turnSeqRef.current += 1;
    const userTurn: PlannerTurn = {
      id: createUniqueTurnId("u", turnSeqRef.current),
      role: "user",
      text: prompt,
      timestamp: new Date().toLocaleTimeString(
        localeRef.current === "vi" ? "vi-VN" : "en-US",
        {
          hour: "2-digit",
          minute: "2-digit",
        }
      ),
    };
    setTurns((prev) => [...prev.slice(-15), userTurn]);

    try {
      const context = plannerContext(storeSnap.graph, pinnedTarget?.nodeId ?? storeSnap.selectedNodeId);
      const livePriceMap: Record<string, number> = {};
      for (const pos of Object.values(storeSnap.paperWallet.positions)) {
        if (!pos?.mint) continue;
        const mint = demoUnderlyingMint(pos.mint);
        const tick = getMintTickSnapshot(mint);
        if (tick.priceUsd !== null && tick.priceUsd > 0) {
          livePriceMap[mint] = tick.priceUsd;
        }
      }
      const requestWorkspaceSession = storeSnap.workspaceSessionId;
      const activePoolObj = activePoolRef.current
        ? storeSnap.pools.find((p) => p.address === activePoolRef.current)
        : storeSnap.pools[0];
      const demoPortfolio = buildDemoWalletPortfolioSnapshot(
        storeSnap.paperWallet,
        storeSnap.pools,
        livePriceMap
      );

      const effectiveActivePoolAddress =
        refreshTarget?.poolAddress || activePoolRef.current || undefined;
      const res = await fetch("/api/whiteboard-plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          prompt,
          ...context,
          activePoolAddress: effectiveActivePoolAddress,
          locale: localeRef.current === "vi" ? "vi" : "en",
          sessionId: sessionIdRef.current || undefined,
          walletAddress: walletAddressRef.current || undefined,
          demoPortfolio,
          ...(forceLlmRetry ? { forceLlmRetry: true } : {}),
          ...(pinnedTarget ? { pinnedTarget } : {}),
          ...(refreshTarget ? { refreshTarget } : {}),
          stream: true,
        }),
      });

      if (requestId !== requestIdRef.current || controller.signal.aborted) {
        void res.body?.cancel().catch(() => {});
        return;
      }

      const headersReceivedAt = Date.now();
      const headerClock = parseServerClock(res);
      let streamServerNowMs: number | null = null;
      let resultReceivedAt = headersReceivedAt;

      if (!res.ok) {
        let serverMessage = "";
        let retryAfterSec: number | null = null;
        try {
          const errBody = (await res.json()) as {
            error?: string;
            retryAfterSec?: number;
          };
          if (typeof errBody.error === "string") serverMessage = errBody.error;
          if (typeof errBody.retryAfterSec === "number") {
            retryAfterSec = errBody.retryAfterSec;
          }
        } catch {
          // Non-JSON error body
        }

        if (requestId !== requestIdRef.current || controller.signal.aborted) {
          return;
        }

        if (res.status === 429) {
          const sec = retryAfterSec ?? 15;
          throw new Error(
            localeRef.current === "vi"
              ? `Bạn gửi quá nhanh (429). Thử lại sau ${sec} giây.`
              : `Rate limit reached (429). Retry in ${sec}s.`
          );
        }

        throw new Error(
          serverMessage ||
            (localeRef.current === "vi"
              ? `Lỗi máy chủ AI (HTTP ${res.status})`
              : `AI Planner returned HTTP ${res.status}`)
        );
      }

      const contentType = (res.headers.get("content-type") || "").toLowerCase();
      let finalPayload: Partial<WhiteboardPlanResponse> | null = null;
      let streamedTrace: AgentToolStep[] = [];

      if (res.body && contentType.includes("ndjson")) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        const processLine = (line: string) => {
          if (requestId !== requestIdRef.current || controller.signal.aborted) {
            return;
          }
          const trimmed = line.trim();
          if (!trimmed) return;
          let event: Record<string, unknown>;
          try {
            event = JSON.parse(trimmed) as Record<string, unknown>;
          } catch {
            return;
          }
          if (
            event.type === "trace" &&
            event.step &&
            typeof event.step === "object"
          ) {
            streamedTrace = upsertToolStep(
              streamedTrace,
              event.step as AgentToolStep
            );
            setActiveTraceSteps(streamedTrace);
          } else if (
            event.type === "result" &&
            event.data &&
            typeof event.data === "object"
          ) {
            finalPayload = event.data as Partial<WhiteboardPlanResponse>;
            resultReceivedAt = Date.now();
            if (typeof event.serverNowMs === "number" && Number.isFinite(event.serverNowMs) && event.serverNowMs > 0) {
              streamServerNowMs = event.serverNowMs;
            }
          } else if (event.type === "error") {
            throw new Error(
              typeof event.error === "string"
                ? event.error
                : typeof event.message === "string"
                  ? event.message
                  : "Agent streaming error"
            );
          }
        };

        // Also wake a pending read when the transport does not propagate abort.
        const cancelReader = () => { void reader.cancel().catch(() => {}); };
        controller.signal.addEventListener("abort", cancelReader, { once: true });
        try {
          while (true) {
            const { value, done } = await reader.read();
            if (requestId !== requestIdRef.current || controller.signal.aborted) return;
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split("\n");
            buffer = lines.pop() ?? "";
            for (const line of lines) processLine(line);
          }
          processLine(buffer + decoder.decode());
        } finally {
          controller.signal.removeEventListener("abort", cancelReader);
          if (!controller.signal.aborted) cancelReader();
          reader.releaseLock();
        }
      } else {
        const jsonBody = (await res.json()) as Partial<WhiteboardPlanResponse> & { serverNowMs?: unknown };
        finalPayload = jsonBody;
        resultReceivedAt = Date.now();
        if (typeof jsonBody.serverNowMs === "number" && Number.isFinite(jsonBody.serverNowMs) && jsonBody.serverNowMs > 0) {
          streamServerNowMs = jsonBody.serverNowMs;
        }
      }

      if (requestId !== requestIdRef.current || controller.signal.aborted) {
        return;
      }

      if (!finalPayload?.nextGraph || !Array.isArray(finalPayload.nextGraph.nodes)) {
        throw new Error(
          localeRef.current === "vi"
            ? "Dữ liệu kế hoạch trả về không hợp lệ."
            : "Invalid graph payload from agent."
        );
      }

      const mergedTrace =
        Array.isArray(finalPayload.toolTrace) && finalPayload.toolTrace.length > 0
          ? finalPayload.toolTrace
          : streamedTrace;

      const newlyAddedNodeIds = Array.isArray(finalPayload.newlyAddedNodeIds)
        ? finalPayload.newlyAddedNodeIds.filter(
            (id): id is string => typeof id === "string" && id.trim().length > 0
          )
        : [];

      if (requestId !== requestIdRef.current || controller.signal.aborted) {
        return;
      }

      const nextSessionId =
        typeof finalPayload.sessionId === "string" &&
        finalPayload.sessionId.trim().length > 0
          ? finalPayload.sessionId.trim()
          : sessionIdRef.current || undefined;
      if (nextSessionId && nextSessionId !== sessionIdRef.current) {
        persistSessionId(nextSessionId);
      }

      const llmCallsUsed =
        typeof finalPayload.llmCallsUsed === "number" &&
        Number.isFinite(finalPayload.llmCallsUsed)
          ? finalPayload.llmCallsUsed
          : undefined;
      const llmUsage = isLlmUsageTelemetry(finalPayload.llmUsage)
        ? finalPayload.llmUsage
        : null;

      const mathAudit = extractMathAuditFromPayload(finalPayload);
      const verdictChecklist = isPreTradeVerdictSummary(
        finalPayload.verdictChecklist
      )
        ? finalPayload.verdictChecklist
        : null;
      const fallbackNotice = isFallbackNotice(finalPayload.fallbackNotice)
        ? finalPayload.fallbackNotice
        : null;

      const rawReply =
        finalPayload.reply ||
        (localeRef.current === "vi"
          ? "Đã cập nhật không gian phân tích DaNeon."
          : "Updated the DaNeon quant workspace.");

      // Ground LLM `update_genui` confirmation text ONLY when genuinely editing an
      // EXISTING GenUI spec (never when creating a brand-new strategy node!).
      let groundedReply = rawReply;
      let groundedTextVi: string | undefined;
      let groundedTextEn: string | undefined;
      const isGenuineExistingSpecEdit =
        finalPayload.action === "update_genui";
      if (isGenuineExistingSpecEdit) {
        const prevNodesById = new Map(
          storeSnap.graph.nodes.map((n) => [n.id, n])
        );
        const addedIdSet = new Set(newlyAddedNodeIds);
        const existingGenUiCandidates = finalPayload.nextGraph.nodes.filter(
          (n) =>
            n.kind === "genui-app" &&
            Boolean(n.genUiApp) &&
            !addedIdSet.has(n.id) &&
            Boolean(prevNodesById.get(n.id)?.genUiApp) &&
            (!finalPayload?.updatedNodeId || n.id === finalPayload.updatedNodeId) &&
            (!pinnedTarget?.nodeId || n.id === pinnedTarget.nodeId)
        );
        // Prefer the node whose genUiApp ACTUALLY changed (handles multi-tab workspaces accurately!)
        const updatedGenUiNode =
          existingGenUiCandidates.find((n) => {
            const prevApp = prevNodesById.get(n.id)?.genUiApp;
            return (
              prevApp !== n.genUiApp &&
              JSON.stringify(prevApp?.widgets ?? null) !==
                JSON.stringify(n.genUiApp?.widgets ?? null)
            );
          }) ??
          (pinnedTarget?.nodeId ? existingGenUiCandidates[0] ?? null : null);

        const prevNode = updatedGenUiNode
          ? prevNodesById.get(updatedGenUiNode.id)
          : undefined;
        if (updatedGenUiNode?.genUiApp && prevNode?.genUiApp) {
          const poolForNode: SolanaPool | null =
            (updatedGenUiNode.poolAddress
              ? storeSnap.pools.find(
                  (p) => p.address === updatedGenUiNode.poolAddress
                )
              : undefined) ??
            activePoolObj ??
            null;
          const shockGrounded = groundShockRowUpdateReply({
            prevSpec: prevNode.genUiApp,
            nextSpec: updatedGenUiNode.genUiApp,
            prompt,
            reply: rawReply,
            pool: poolForNode,
            isVi: localeRef.current === "vi",
            values: updatedGenUiNode.genUiValues,
          });
          groundedReply = shockGrounded.reply;
          groundedTextVi = shockGrounded.textVi;
          groundedTextEn = shockGrounded.textEn;
        }
      }

      const result: WhiteboardPlanResponse = {
        reply: groundedReply,
        toolTrace: mergedTrace,
        newlyAddedNodeIds,
        nextGraph: finalPayload.nextGraph,
        updatedNodeId: finalPayload.updatedNodeId,
        action:
          typeof finalPayload.action === "string" ? finalPayload.action : undefined,
        suggestedPreset:
          finalPayload.suggestedPreset === "top-solana" ||
          finalPayload.suggestedPreset === "rwa" ||
          finalPayload.suggestedPreset === "meme"
            ? finalPayload.suggestedPreset
            : undefined,
        filterQuery:
          typeof finalPayload.filterQuery === "string"
            ? finalPayload.filterQuery
            : undefined,
        plannerSource: finalPayload.plannerSource === "llm" ? "llm" : "local",
        sessionId: nextSessionId,
        llmCallsUsed,
        llmUsage,
        mathAudit,
        verdictChecklist,
        fallbackNotice,
      };

      if (requestId !== requestIdRef.current || controller.signal.aborted) {
        return;
      }

      const latest = useWorkbenchStore.getState();
      if (latest.workspaceSessionId !== requestWorkspaceSession) {
        return;
      }
      const stale = latest.activePoolAddress !== storeSnap.activePoolAddress ||
        latest.selectedNodeId !== storeSnap.selectedNodeId || plannerContextChanged(storeSnap.graph, latest.graph);
      const editsBoard = result.action === "update_genui" || result.action === "mutate_params" || pinnedTarget !== null;
      if (editsBoard && stale) throw new Error(localeRef.current === "vi"
        ? "Bảng hoặc slider vừa thay đổi. Hãy gửi lại để tính theo trạng thái mới."
        : "Your board or sliders changed. Resubmit to use the latest state.");
      if (refreshTarget && refreshTarget.mode !== "wallet-audit" && result.action !== "reply") {
        const returnedGenUi =
          (result.updatedNodeId
            ? result.nextGraph.nodes.find((n) => n.id === result.updatedNodeId && n.kind === "genui-app")
            : undefined) ??
          result.nextGraph.nodes.find(
            (n) => newlyAddedNodeIds.includes(n.id) && n.kind === "genui-app"
          ) ??
          result.nextGraph.nodes.find((n) => n.kind === "genui-app");
        const returnedSpec = returnedGenUi?.genUiApp;
        const returnedPrimary = returnedSpec?.strategySource?.market?.primaryPool as Partial<SolanaPool> | undefined;
        const returnedMint = returnedSpec?.evaluatedSpotMint ?? returnedPrimary?.baseMint;
        const returnedPoolAddr =
          returnedSpec?.swapTargetPoolAddress ??
          returnedPrimary?.address ??
          returnedGenUi?.poolAddress;
        const returnedVenue = returnedPrimary?.dexId;
        const targetMismatched =
          !returnedSpec ||
          (Boolean(refreshTarget.mint) && returnedMint !== refreshTarget.mint) ||
          (Boolean(refreshTarget.poolAddress) && returnedPoolAddr !== refreshTarget.poolAddress) ||
          (Boolean(refreshTarget.venue) && Boolean(returnedVenue) && returnedVenue !== refreshTarget.venue);
        if (targetMismatched) {
          const mismatchMsg =
            localeRef.current === "vi"
              ? "Pool hoặc mint gốc không còn khớp với dữ liệu mới. Chưa cập nhật bảng — hãy chọn lại đúng pool."
              : "Original mint or pool no longer matches live evidence. Workspace unchanged — please re-select the target pool.";
          setActiveTraceSteps([]);
          turnSeqRef.current += 1;
          setTurns((prev) => [
            ...prev.slice(-15),
            {
              id: createUniqueTurnId("a", turnSeqRef.current),
              role: "assistant",
              text: mismatchMsg,
              sourcePrompt: prompt,
              toolTrace: mergedTrace,
              plannerSource: result.plannerSource,
              newlyAddedCount: 0,
              sessionId: nextSessionId,
              llmCallsUsed,
              llmUsage,
              mathAudit: null,
              verdictChecklist: null,
              fallbackNotice,
              timestamp: new Date().toLocaleTimeString(
                localeRef.current === "vi" ? "vi-VN" : "en-US",
                {
                  hour: "2-digit",
                  minute: "2-digit",
                }
              ),
            },
          ]);
          return;
        }
      }

      // Register verified server-clock skew for returned plans without mutating snapshot timestamps or bindings.
      const effectiveServerNowMs =
        streamServerNowMs !== null
          ? streamServerNowMs
          : headerClock.serverNowMs !== null
            ? headerClock.serverNowMs + Math.max(0, resultReceivedAt - headersReceivedAt)
            : null;
      if (effectiveServerNowMs !== null && !headerClock.invalidAge) {
        const precisionSlack = streamServerNowMs !== null ? 0 : headerClock.httpDatePrecision ? 999 : 0;
        const serverLimit = effectiveServerNowMs + precisionSlack;
        const skewMs = effectiveServerNowMs - resultReceivedAt;
        for (const node of finalPayload.nextGraph.nodes) {
          const spec = node.kind === "genui-app" ? node.genUiApp : undefined;
          if (!spec) continue;
          const binding = spec.strategySource?.executionBinding ?? spec.walletExecution?.binding;
          if (!binding) continue;
          const timestamps: number[] = [];
          const pushTs = (val: unknown) => {
            if (typeof val === "number" && Number.isFinite(val) && val > 0) timestamps.push(val);
          };
          pushTs(spec.walletExecution?.observedAt);
          const m = spec.strategySource?.market;
          if (m) {
            const inspectPool = (raw: unknown) => {
              const p = raw as Partial<SolanaPool> | null | undefined;
              pushTs(p?.observation?.observedAt);
              pushTs(p?.clmmObservation?.observedAt);
              pushTs(p?.feeObservation?.observedAt);
            };
            inspectPool(m.primaryPool);
            if (Array.isArray(m.pools)) {
              for (const p of m.pools) inspectPool(p);
            }
            const scan = m.multiPoolScan as {
              primaryCrypto?: { pool?: unknown };
              secondaryCrypto?: { pool?: unknown };
              goldRwa?: { pool?: unknown };
              equityRwa?: { pool?: unknown };
            } | undefined;
            if (scan && typeof scan === "object") {
              inspectPool(scan.primaryCrypto?.pool);
              inspectPool(scan.secondaryCrypto?.pool);
              inspectPool(scan.goldRwa?.pool);
              inspectPool(scan.equityRwa?.pool);
            }
            const jup = m.jupiter as { quote?: { observedAt?: unknown }; fetchedAt?: unknown } | null | undefined;
            pushTs(jup?.quote?.observedAt);
            if (typeof jup?.fetchedAt === "string") pushTs(Date.parse(jup.fetchedAt));
            const risk = m.risk as { onChain?: { fetchedAt?: unknown } } | null | undefined;
            if (typeof risk?.onChain?.fetchedAt === "string") pushTs(Date.parse(risk.onChain.fetchedAt));
          }
          if (timestamps.every((ts) => ts <= serverLimit)) {
            registerVerifiedPlanClockSkew(binding, skewMs);
          }
        }
      }

      if (result.action !== "reply") {
        if (refreshTarget) {
          onPlanAppliedRef.current(result, prompt, refreshTarget);
        } else {
          onPlanAppliedRef.current(result, prompt);
        }
      }
      setActiveTraceSteps([]);

      turnSeqRef.current += 1;
      const aiTurn: PlannerTurn = {
        id: createUniqueTurnId("a", turnSeqRef.current),
        role: "assistant",
        text: result.reply,
        ...(groundedTextVi ? { textVi: groundedTextVi } : {}),
        ...(groundedTextEn ? { textEn: groundedTextEn } : {}),
        sourcePrompt: prompt,
        ...(pinnedTarget ? { pinnedTarget } : {}),
        toolTrace: mergedTrace,
        plannerSource: result.plannerSource,
        newlyAddedCount: newlyAddedNodeIds.length,
        sessionId: nextSessionId,
        llmCallsUsed,
        llmUsage,
        mathAudit,
        verdictChecklist,
        fallbackNotice,
        timestamp: new Date().toLocaleTimeString(
          localeRef.current === "vi" ? "vi-VN" : "en-US",
          {
            hour: "2-digit",
            minute: "2-digit",
          }
        ),
      };
      setTurns((prev) => [...prev.slice(-15), aiTurn]);
    } catch (err) {
      const isAbortError =
        controller.signal.aborted ||
        requestId !== requestIdRef.current ||
        (err instanceof DOMException && err.name === "AbortError") ||
        (err instanceof Error && err.name === "AbortError");
      if (isAbortError) {
        return;
      }
      const msg =
        err instanceof Error
          ? err.message
          : localeRef.current === "vi"
            ? "Không thể kết nối AI Planner."
            : "Failed to reach AI Planner.";
      setErrorMsg(msg);
      setActiveTraceSteps([]);
      toast.error(msg);
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      if (requestId === requestIdRef.current) {
        submittingRef.current = false;
        setSubmitting(false);
        onRunningChangeRef.current?.(false);
      }
    }
  }, [cancelActiveRequest, persistSessionId, setErrorMsg, setInput]);

  // Trigger submission when Top Bar Quick-Ask or panels send externalPromptRequest
  useEffect(() => {
    if (!externalPromptRequest || !externalPromptRequest.text.trim()) return;
    if (externalPromptRequest.seq === lastExternalReqSeqRef.current) return;
    lastExternalReqSeqRef.current = externalPromptRequest.seq;

    let cancelled = false;
    void Promise.resolve().then(() => {
      if (!cancelled) {
        void submitPrompt(externalPromptRequest.text, {
          refreshTarget: externalPromptRequest.refreshTarget ?? null,
        });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [externalPromptRequest, submitPrompt]);

  // Backwards-compatible trigger for legacy externalPrompt prop
  useEffect(() => {
    if (!externalPrompt || !externalPrompt.text.trim()) return;
    if (externalPrompt.id === lastExternalIdRef.current) return;
    lastExternalIdRef.current = externalPrompt.id;

    let cancelled = false;
    void Promise.resolve().then(() => {
      if (!cancelled) {
        void submitPrompt(externalPrompt.text, {
          pinnedTarget: externalPrompt.pinnedTarget,
        });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [externalPrompt, submitPrompt]);

  // Clear chat turns & session when RightSidebar header Clear button is clicked
  useEffect(() => {
    if (clearRequestSeq === lastClearSeqRef.current) return;
    lastClearSeqRef.current = clearRequestSeq;

    let cancelled = false;
    void Promise.resolve().then(() => {
      if (!cancelled) {
        resetChatAndSession();
      }
    });
    return () => {
      cancelled = true;
    };
  }, [clearRequestSeq, resetChatAndSession]);

  // Prefill composer when user clicks "Evolve AI" on a GenUI panel
  useEffect(() => {
    if (!prefillPrompt || !prefillPrompt.text.trim()) return;
    if (prefillPrompt.id === lastPrefillIdRef.current) return;
    lastPrefillIdRef.current = prefillPrompt.id;

    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled) return;
      setInput(prefillPrompt.text);
      requestAnimationFrame(() => {
        const el = inputRef.current;
        if (el) {
          el.focus();
          const len = prefillPrompt.text.length;
          el.setSelectionRange(len, len);
        }
      });
    });
    return () => {
      cancelled = true;
    };
  }, [prefillPrompt]);

  const activePool = useMemo(() => {
    if (!activePoolAddress) return pools[0] ?? null;
    return pools.find((p) => p.address === activePoolAddress) ?? null;
  }, [pools, activePoolAddress]);

  const activePairLabel = activePool
    ? `${activePool.baseSymbol}/${activePool.quoteSymbol}`
    : "";

  const walletShortLabel = walletAddress
    ? shortenSolanaAddress(walletAddress)
    : "toly.sol";

  const starterCards = useMemo(
    () => [
      {
        icon: GitFork,
        id: "dag-chain-100sol",
        title: t(
          "100 SOL · Jito → Kamino → Orca LP",
          "100 SOL · Jito → Kamino → Orca LP"
        ),
        prompt: t(chainPrompt.vi, chainPrompt.en),
      },
      {
        icon: Layers,
        id: "multi-pool-3k",
        title: t(
          "$3k Crypto + RWA, thử kịch bản lỗ $300",
          "$3k Crypto + RWA, $300 stress budget"
        ),
        prompt: t(budgetPrompt.vi, budgetPrompt.en),
      },
      ...(activePairLabel ? [{
        icon: ChartNoAxesCombined,
        id: "backtest-90d",
        title: t(
          `Backtest LP ${activePairLabel} ±15% · tối đa 90 ngày`,
          `LP backtest · ${activePairLabel} ±15% · up to 90d`
        ),
        prompt: t(lpReplayPrompt(activePairLabel, "vi"), lpReplayPrompt(activePairLabel, "en")),
      }] : []),
      {
        icon: Wallet,
        id: "wallet-surgery",
        title: walletAddress
          ? t(
              `Kiểm toán & tái cân bằng ví ${walletShortLabel}`,
              `Audit & rebalance ${walletShortLabel} (PAXG)`
            )
          : t(
              "Kiểm toán & tái cân bằng ví toly.sol",
              "Audit & rebalance toly.sol (PAXG)"
            ),
        prompt: t(walletAuditPrompt(walletAddress, "vi"), walletAuditPrompt(walletAddress, "en")),
      },
    ],
    [activePairLabel, walletAddress, walletShortLabel, t]
  );

  const handleComposerKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void submitPrompt(input);
    }
  };

  // Auto-grow composer textarea smoothly for long strategy prompts (min 44px -> max 220px)
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    const MAX_COMPOSER_HEIGHT = 220;
    const MIN_COMPOSER_HEIGHT = 44;
    el.style.height = "auto";
    const nextHeight = Math.min(Math.max(el.scrollHeight, MIN_COMPOSER_HEIGHT), MAX_COMPOSER_HEIGHT);
    el.style.height = `${nextHeight}px`;
    el.style.overflowY = el.scrollHeight > MAX_COMPOSER_HEIGHT ? "auto" : "hidden";
  }, [input, visible]);

  return (
    <div className="relative z-10 isolate flex min-h-0 flex-1 flex-col overflow-hidden bg-surface-0">
      {/* Conversation Feed */}
      <div
        ref={feedRef}
        className={`daneon-scroll min-h-0 flex-1 overflow-y-auto px-3.5 py-2.5 ${
          turns.length === 0 && !submitting ? "flex flex-col" : "space-y-4"
        }`}
      >
        {turns.length === 0 && !submitting ? (
          <div className="flex w-full flex-col items-start gap-2 pt-0.5 pb-1.5">
            {visible && <PoolDiscovery activeAddress={activePoolAddress} onSelect={onExplorePool} />}
            <h2 data-testid="ai-empty-heading" className="pt-0.5 text-[13px] font-semibold text-zinc-100">
              {t("Thử phân tích", "Try an analysis")}
            </h2>
            <div className="flex w-full flex-col items-start gap-1">
              {starterCards.map((card) => (
                <button
                  key={card.id}
                  type="button"
                  data-testid={`ai-starter-${card.id}`}
                  onClick={() => void submitPrompt(card.prompt)}
                  title={card.prompt}
                  className="group flex min-h-9 w-full items-center gap-2 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2.5 py-2 text-left text-[12px] leading-snug text-zinc-200 transition-colors hover:border-border-focus hover:bg-surface-2"
                >
                  <card.icon className="size-3.5 shrink-0 text-accent" aria-hidden="true" />
                  <span className="min-w-0 flex-1 break-words">{card.title}</span>
                  <ArrowUpRight className="size-3.5 shrink-0 text-zinc-500 group-hover:text-accent" aria-hidden="true" />
                </button>
              ))}
            </div>
          </div>
        ) : (
          <>
            {turns.length > 0 && (
              <div className="flex items-center justify-between gap-2">
                <div ref={sessionMenuRef} className="relative min-w-0 max-w-full">
                  <button
                    type="button"
                    data-testid="harness-session-pill"
                    aria-expanded={sessionMenuOpen}
                    aria-haspopup="menu"
                    onClick={() => setSessionMenuOpen((prev) => !prev)}
                    title={sessionDisplayLabel}
                    className="inline-flex max-w-full items-center gap-1.5 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 py-0.5 text-[11px] font-medium text-zinc-300 transition hover:border-border-focus hover:bg-surface-2 hover:text-zinc-100"
                  >
                    <MessageSquare
                      className="h-3 w-3 shrink-0 text-zinc-400"
                      aria-hidden="true"
                    />
                    <span className="truncate">{sessionDisplayLabel}</span>
                    <ChevronDown
                      className={`h-3 w-3 shrink-0 text-zinc-400 transition-transform ${
                        sessionMenuOpen ? "rotate-180 text-zinc-200" : ""
                      }`}
                      aria-hidden="true"
                    />
                  </button>
                  {sessionMenuOpen && (
                    <div
                      role="menu"
                      className="absolute left-0 top-full z-30 mt-1.5 w-52 overflow-hidden rounded-[var(--radius-panel)] border border-border bg-surface-2 p-1 shadow-xl"
                    >
                      <div className="px-2 py-1 text-[10.5px] text-zinc-400">
                        {t(
                          `Phiên hiện tại · ${Math.max(1, Math.ceil(turns.length / 2))} lượt`,
                          `Current chat · ${Math.max(1, Math.ceil(turns.length / 2))} ${Math.ceil(turns.length / 2) === 1 ? "turn" : "turns"}`
                        )}
                      </div>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={resetChatAndSession}
                        className="mt-0.5 flex w-full items-center gap-1.5 rounded-[var(--radius-control)] px-2 py-1.5 text-left text-xs font-medium text-zinc-100 transition hover:bg-surface-3"
                      >
                        <Plus className="h-3.5 w-3.5 text-zinc-300" aria-hidden="true" />
                        <span>{t("Phiên mới", "New chat")}</span>
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}

            {turns.map((turn, turnIdx) => {
              const toolPills =
                turn.toolTrace && turn.toolTrace.length > 0
                  ? getUniqueToolPills(
                      turn.toolTrace,
                      locale === "vi",
                      coingeckoModeLabel
                    )
                  : [];
              const verdict = turn.verdictChecklist ?? null;
              const semantic = turn.mathAudit?.semanticFidelity;
              const isMathVerified = Boolean(turn.mathAudit?.verified);
              const isSemanticMismatch = semantic?.status === "mismatch";
              const isSemanticPartial = semantic?.status === "partial";
              const isFallbackTurn = Boolean(
                turn.fallbackNotice?.isFallback ||
                  (turn.plannerSource === "local" && (turn.llmCallsUsed ?? 0) > 0)
              );
              const retryPrompt =
                turn.sourcePrompt ||
                (turnIdx > 0 && turns[turnIdx - 1]?.role === "user"
                  ? turns[turnIdx - 1].text
                  : undefined);
              const message = locale === "vi" ? (turn.textVi ?? turn.text) : (turn.textEn ?? turn.text);
              const starter = turn.role === "user"
                ? starterCards.find(card => card.prompt === message)
                : null;
              const showAuditDisclosure = Boolean(
                (turn.mathAudit && !isMathVerified) ||
                  isSemanticMismatch ||
                  isSemanticPartial
              );

              return (
                <div
                  key={turn.id}
                  className={`flex flex-col ${
                    turn.role === "user" ? "items-end" : "items-start"
                  }`}
                >
                  <div
                    className={
                      turn.role === "user"
                        ? "max-w-[90%] rounded-2xl rounded-br-md bg-surface-2 px-3.5 py-2.5 text-[13px] leading-relaxed text-zinc-100"
                        : "w-full max-w-full px-0.5 py-0.5 text-[13px] leading-relaxed text-zinc-200"
                    }
                  >
                    {starter ? (
                      <details data-testid="starter-prompt">
                        <summary className="cursor-pointer font-medium">{starter.title}</summary>
                        <p className="mt-2 whitespace-pre-wrap break-words text-zinc-300">{message}</p>
                      </details>
                    ) : <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{message}</p>}

                    {isFallbackTurn && turn.fallbackNotice && !showAuditDisclosure && (
                      <p className="mt-1.5 text-[11px] text-amber-300">
                        {humanizeFallbackReason(turn.fallbackNotice.reason, locale)}
                      </p>
                    )}

                    {/* Collapsible Unsafe Risk Conditions (rendered ONLY when unsafe/warning checks exist) */}
                    {turn.role === "assistant" && verdict && (() => {
                      const unsafeChecks = verdict.checks.filter(
                        (c) => c.status !== "pass"
                      );
                      if (unsafeChecks.length === 0) return null;
                      const failCount = unsafeChecks.filter(
                        (c) => c.status === "fail"
                      ).length;
                      const warnCount = unsafeChecks.filter(
                        (c) => c.status === "warn"
                      ).length;
                      return (
                        <details
                          data-testid="chat-criteria-summary"
                          className={`relative z-10 daneon-disclosure mt-2 rounded-[var(--radius-control)] border-l-2 bg-surface-2/80 px-2.5 py-1.5 text-[11px] ${
                            failCount > 0
                              ? "border-l-down"
                              : "border-l-amber-400/75"
                          }`}
                        >
                          <summary className="relative z-10 font-medium text-zinc-200">
                            <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 tabular-nums">
                              {failCount > 0 && (
                                <span className="inline-flex items-center gap-1.5 font-medium text-down">
                                  <span className="h-1.5 w-1.5 rounded-full bg-down" aria-hidden="true" />
                                  {t(
                                    `${failCount} rủi ro`,
                                    `${failCount} ${failCount === 1 ? "risk" : "risks"}`
                                  )}
                                </span>
                              )}
                              {warnCount > 0 && (
                                <span className="inline-flex items-center gap-1.5 font-medium text-amber-300">
                                  <span className="h-1.5 w-1.5 rounded-full bg-amber-400" aria-hidden="true" />
                                  {t(
                                    `${warnCount} lưu ý`,
                                    `${warnCount} ${warnCount === 1 ? "note" : "notes"}`
                                  )}
                                </span>
                              )}
                            </span>
                          </summary>
                          <ul className="mt-2 space-y-1.5 border-t border-border pt-2">
                            {unsafeChecks.map((item: PreTradeCheckItem) => {
                              const isWarn = item.status === "warn";
                              return (
                                <li
                                  key={item.id}
                                  className="flex items-start gap-1.5 text-[11px] leading-snug"
                                >
                                  <span
                                    aria-hidden="true"
                                    className={
                                      isWarn
                                        ? "shrink-0 font-semibold text-amber-300"
                                        : "shrink-0 font-semibold text-down"
                                    }
                                  >
                                    {isWarn ? "⚠" : "✗"}
                                  </span>
                                  <div className="min-w-0 flex-1">
                                    <span className="font-medium text-zinc-200">
                                      {locale === "vi" ? item.labelVi : item.labelEn}:
                                    </span>{" "}
                                    <span
                                      className={
                                        isWarn ? "text-amber-300" : "text-down"
                                      }
                                    >
                                      {locale === "vi" ? item.detailVi : item.detailEn}
                                    </span>
                                  </div>
                                </li>
                              );
                            })}
                          </ul>
                        </details>
                      );
                    })()}

                    {/* Collapsible Math/Semantic Warning Disclosure (hidden when verification passes cleanly) */}
                    {turn.role === "assistant" && showAuditDisclosure && (
                      <details
                        data-testid="chat-math-verified-badge"
                        data-verified="false"
                        data-fidelity-status={semantic?.status ?? "unscored"}
                        className={`relative z-10 daneon-disclosure mt-1.5 rounded-[var(--radius-control)] border px-2.5 py-1.5 text-[11px] ${
                          isSemanticMismatch
                            ? "border-down/40 bg-down/[0.08]"
                            : "border-amber-400/35 bg-amber-400/[0.06]"
                        }`}
                      >
                        <summary
                          title={
                            turn.mathAudit
                              ? t(
                                  `Đã kiểm tra ${turn.mathAudit.boundaryPointsTested} điểm biên${turn.mathAudit.repaired ? " · Đã tự chỉnh sửa" : ""}${turn.llmCallsUsed ? ` · ${turn.llmCallsUsed} vòng xử lý` : ""}`,
                                  `Checked ${turn.mathAudit.boundaryPointsTested} boundary points${turn.mathAudit.repaired ? " · Auto-repaired" : ""}${turn.llmCallsUsed ? ` · ${turn.llmCallsUsed} passes` : ""}`
                                )
                              : undefined
                          }
                          className="relative z-10 text-zinc-300"
                        >
                          <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
                            {turn.mathAudit && isSemanticMismatch ? (
                              <>
                                <AlertTriangle
                                  className="h-3 w-3 shrink-0 text-down"
                                  aria-hidden="true"
                                />
                                <span className="truncate font-medium text-down">
                                  {t("Không khớp đề bài", "Mismatch")}
                                </span>
                                {semantic && (
                                  <>
                                    <span aria-hidden="true" className="text-zinc-500">
                                      ·
                                    </span>
                                    <span className="shrink-0 font-mono text-red-200">
                                      {semantic.checksPassed}/{semantic.checksTotal}
                                    </span>
                                  </>
                                )}
                              </>
                            ) : turn.mathAudit && isMathVerified && isSemanticPartial ? (
                              <>
                                <AlertTriangle
                                  className="h-3 w-3 shrink-0 text-amber-300"
                                  aria-hidden="true"
                                />
                                <span className="truncate font-medium text-amber-300">
                                  {t(
                                    `Khớp một phần${turn.mathAudit.semanticFidelity ? ` (${turn.mathAudit.semanticFidelity.checksPassed}/${turn.mathAudit.semanticFidelity.checksTotal})` : ""}`,
                                    `Partial Match${turn.mathAudit.semanticFidelity ? ` (${turn.mathAudit.semanticFidelity.checksPassed}/${turn.mathAudit.semanticFidelity.checksTotal})` : ""}`
                                  )}
                                </span>
                              </>
                            ) : (
                              <>
                                <AlertTriangle
                                  className="h-3 w-3 shrink-0 text-amber-300"
                                  aria-hidden="true"
                                />
                                <span className="truncate font-medium text-amber-300">
                                  {t(
                                    `Cảnh báo công thức${turn.mathAudit ? ` (${turn.mathAudit.checksPassed}/${turn.mathAudit.checksTotal})` : ""}`,
                                    `Formula Notice${turn.mathAudit ? ` (${turn.mathAudit.checksPassed}/${turn.mathAudit.checksTotal})` : ""}`
                                  )}
                                </span>
                              </>
                            )}
                          </span>
                        </summary>
                        <div className="mt-2 space-y-1.5 border-t border-border pt-2 text-[11px] text-zinc-400">
                          {semantic && (
                            <div
                              className={`rounded-[var(--radius-control)] border px-2 py-1.5 ${
                                semantic.status === "exact"
                                  ? "border-up/25 bg-up/[0.06] text-up"
                                  : semantic.status === "mismatch"
                                    ? "border-down/35 bg-down/10 text-red-200"
                                    : "border-amber-400/30 bg-amber-400/10 text-amber-200"
                              }`}
                            >
                              <div className="font-medium tabular-nums">
                                {semantic.status === "mismatch"
                                  ? t(
                                      `Không khớp đề bài: ${semantic.checksPassed}/${semantic.checksTotal}`,
                                      `Mismatch: ${semantic.checksPassed}/${semantic.checksTotal}`
                                    )
                                  : t(
                                      `Khớp đề bài: ${semantic.checksPassed}/${semantic.checksTotal}`,
                                      `Prompt Match: ${semantic.checksPassed}/${semantic.checksTotal}`
                                    )}
                              </div>
                              {semantic.missingProtocols.length > 0 && (
                                <div className="mt-0.5 font-mono text-[10.5px]">
                                  {t("Thiếu giao thức:", "Missing protocols:")}{" "}
                                  {semantic.missingProtocols.join(", ")}
                                </div>
                              )}
                              {semantic.missingParams.length > 0 && (
                                <div className="mt-0.5 text-[10.5px]">
                                  {t("Thiếu thông số:", "Missing params:")}{" "}
                                  <span className="font-medium">
                                    {semantic.missingParams
                                      .map((p) => humanizeChatSemanticItem(p, locale))
                                      .join(", ")}
                                  </span>
                                </div>
                              )}
                              {semantic.missingDeliverables.length > 0 && (
                                <div className="mt-0.5 text-[10.5px]">
                                  {t("Thiếu đầu ra:", "Missing deliverables:")}{" "}
                                  <span className="font-medium">
                                    {semantic.missingDeliverables
                                      .map((d) => humanizeChatSemanticItem(d, locale))
                                      .join(", ")}
                                  </span>
                                </div>
                              )}
                            </div>
                          )}
                          {(() => {
                            const friendlyReason = turn.fallbackNotice?.isFallback
                              ? humanizeFallbackReason(turn.fallbackNotice.reason, locale)
                              : null;
                            if (!friendlyReason) return null;
                            return (
                              <div className="text-[11px] leading-snug text-zinc-300">
                                {friendlyReason}
                              </div>
                            );
                          })()}
                          {toolPills.length > 0 && (
                            <div className="flex flex-wrap items-center gap-1.5">
                              {toolPills.map((pillLabel) => (
                                <span
                                  key={pillLabel}
                                  className="inline-flex items-center gap-1 rounded-full bg-surface-2 px-2 py-0.5 text-[11px] text-zinc-300"
                                >
                                  <CheckCircle2
                                    className="h-3 w-3 shrink-0 text-accent"
                                    aria-hidden="true"
                                  />
                                  <span className="max-w-[160px] truncate">
                                    {pillLabel}
                                  </span>
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      </details>
                    )}

                    <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500">
                      <span className="font-mono tabular-nums">{turn.timestamp}</span>
                      {turn.role === "assistant" && (
                        <div className="flex flex-wrap items-center justify-end gap-2">
                          {turn.llmUsage && turn.llmUsage.totalTokens > 0 && (
                            <span
                              data-testid="chat-llm-usage-pill"
                              title={t(
                                `${turn.llmUsage.promptTokens.toLocaleString("en-US")} in · ${turn.llmUsage.completionTokens.toLocaleString("en-US")} out${turn.llmUsage.estimatedCostUsd == null ? "" : " · ~$" + turn.llmUsage.estimatedCostUsd.toFixed(6)} (${turn.llmUsage.model})${turn.llmCallsUsed ? ` · ${turn.llmCallsUsed} LLM` : ""}${turn.mathAudit ? ` · ${turn.mathAudit.boundaryPointsTested} điểm biên` : ""}`,
                                `${turn.llmUsage.promptTokens.toLocaleString("en-US")} in · ${turn.llmUsage.completionTokens.toLocaleString("en-US")} out${turn.llmUsage.estimatedCostUsd == null ? "" : " · ~$" + turn.llmUsage.estimatedCostUsd.toFixed(6)} (${turn.llmUsage.model})${turn.llmCallsUsed ? ` · ${turn.llmCallsUsed} LLM` : ""}${turn.mathAudit ? ` · ${turn.mathAudit.boundaryPointsTested} boundary pts` : ""}`
                              )}
                              className="font-mono text-[10.5px] tabular-nums text-zinc-500"
                            >
                              {formatCompactTokens(turn.llmUsage.totalTokens)} tok
                              {turn.llmUsage.cacheHitTokens > 0
                                ? ` · ${Math.round(turn.llmUsage.cacheHitRatePct)}% cache`
                                : ""}
                            </span>
                          )}
                          {isFallbackTurn && retryPrompt && (
                            <button
                              type="button"
                              data-testid="chat-retry-ai-btn"
                              disabled={submitting}
                              onClick={() =>
                                void submitPrompt(retryPrompt, {
                                  forceLlmRetry: true,
                                  ...(turn.pinnedTarget
                                    ? { pinnedTarget: turn.pinnedTarget }
                                    : {}),
                                })
                              }
                              className="relative z-10 inline-flex h-5 cursor-pointer items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-2 px-1.5 text-[10.5px] font-medium text-zinc-300 transition-colors hover:border-border-focus hover:text-zinc-100 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              <RotateCcw className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                              <span>{t("Thử lại", "Retry")}</span>
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}

            {!submitting && !errorMsg && turns.at(-1)?.role === "assistant" && questions.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {questions.filter(q => q !== turns.at(-1)?.sourcePrompt).map(q => (
                  <button type="button" key={q} onClick={() => void submitPrompt(q)}
                    className="rounded-full border border-border bg-surface-1 px-2.5 py-1 text-left text-[11px] text-zinc-300 transition hover:border-border-focus hover:text-zinc-100">
                    {q}
                  </button>
                ))}
              </div>
            )}

            {/* Live Streaming Tool Trace */}
            {submitting && (
              <div className="rounded-2xl bg-surface-1 px-3.5 py-3 text-xs">
                <div className="flex items-center gap-2 text-zinc-200">
                  <Loader2
                    className="h-3.5 w-3.5 animate-spin text-zinc-400"
                    aria-hidden="true"
                  />
                  <span className="font-medium">
                    {t("Đang lấy dữ liệu...", "Fetching data...")}
                  </span>
                </div>
                {activeTraceSteps.length > 0 && (
                  <div className="mt-2 space-y-1 border-t border-border/60 pt-2">
                    {activeTraceSteps.map((step) => (
                      <div
                        key={step.id}
                        className="flex items-center gap-1.5 text-[11px] text-zinc-400"
                      >
                        {step.status === "unavailable" ? (
                          <AlertTriangle className="h-3 w-3 shrink-0 text-amber-300" aria-hidden="true" />
                        ) : step.status === "done" ? (
                          <CheckCircle2
                            className="h-3 w-3 shrink-0 text-up"
                            aria-hidden="true"
                          />
                        ) : (
                          <Loader2
                            className="h-3 w-3 shrink-0 animate-spin text-zinc-400"
                            aria-hidden="true"
                          />
                        )}
                        {step.status === "unavailable" ? (
                          <span role="status" className="min-w-0 break-words text-amber-200">{step.summary || step.label}</span>
                        ) : (
                          <span className="truncate">{step.label}</span>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* Inline Error Banner (429 rate-limit / network error) */}
      {errorMsg && (
        <div className="shrink-0 bg-surface-0 px-4 py-2">
          <PanelState
            compact
            status="error"
            title={errorMsg}
            onRetry={() => setErrorMsg(null)}
          />
        </div>
      )}

      {/* Airy Borderless Floating Composer (auto-expands cleanly for long prompts) */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submitPrompt(input);
        }}
        className="shrink-0 bg-surface-0 px-3.5 pb-3.5 pt-2"
      >
        <div className="@container rounded-[22px] bg-surface-2 px-4 pt-3 pb-2.5 ring-1 ring-white/[0.06] transition-all focus-within:ring-white/[0.16]">
          <textarea
            ref={inputRef}
            rows={1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleComposerKeyDown}
            disabled={submitting}
            placeholder={t(
              "Hỏi về token, LP hoặc chiến lược...",
              "Ask about a token, LP, or strategy..."
            )}
            aria-label={t("Nhập câu hỏi hoặc lệnh", "Enter prompt or command")}
            className="daneon-scroll block min-h-[44px] max-h-[220px] w-full resize-none bg-transparent text-[13px] leading-[1.55] text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus-visible:outline-none disabled:opacity-60"
          />

          <div className="mt-2 flex items-center justify-between gap-2">
            <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
              <span className="inline-flex min-w-0 max-w-[140px] items-center gap-1.5 rounded-full bg-surface-3/75 px-2.5 py-1 font-mono text-[11px] text-zinc-300">
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-up" aria-hidden="true" />
                <span className="truncate">{activePairLabel}</span>
              </span>
            </div>

            <div className="flex shrink-0 items-center">
              <button
                type={submitting ? "button" : "submit"}
                onClick={submitting ? cancelActiveRequest : undefined}
                disabled={!submitting && input.trim().length === 0}
                title={submitting ? t("Dừng", "Stop") : t("Gửi (Enter)", "Send (Enter)")}
                aria-label={submitting ? t("Dừng", "Stop") : t("Gửi", "Send")}
                className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-btn-primary text-btn-primary-fg transition hover:bg-btn-primary-hover disabled:cursor-not-allowed disabled:bg-surface-3 disabled:text-zinc-500"
              >
                {submitting ? (
                  <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                ) : (
                  <ArrowUp className="h-4 w-4" aria-hidden="true" />
                )}
              </button>
            </div>
          </div>
        </div>
      </form>
    </div>
  );
}
