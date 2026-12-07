"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowUp,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ExternalLink,
  Layers,
  Loader2,
  MessageSquare,
  Plus,
  RotateCcw,
  Sparkles,
  TrendingUp,
  Wallet,
} from "lucide-react";
import { toast } from "sonner";
import type { PoolPreset } from "@/lib/types";
import type { GenUiMathAudit } from "@/lib/genui-engine";
import type { FallbackNotice, LlmUsageTelemetry } from "@/lib/genui/types";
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

export type HarnessMathAudit = GenUiMathAudit;

export interface WhiteboardPlanResponse {
  reply: string;
  toolTrace: AgentToolStep[];
  newlyAddedNodeIds?: string[];
  nextGraph: WhiteboardGraphState;
  action?: string;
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
    typeof r.estimatedCostUsd === "number" &&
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
    return isVi ? "Toán lượng tử" : "Quant Math";
  }
  if (tool.includes("verify_formula") || tool.includes("math_verifier")) {
    return isVi ? "Kiểm toán AST" : "AST Verifier";
  }
  if (tool.includes("coingecko") || tool.includes("pool") || tool.includes("market")) {
    return coingeckoModeLabel;
  }
  if (tool.includes("solana") || tool.includes("token") || tool.includes("wallet")) {
    return "Solana RPC";
  }
  if (tool.includes("jupiter") || tool.includes("swap")) {
    return "Jupiter Swap";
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
    const label = formatToolPillLabel(step, isVi, coingeckoModeLabel);
    if (label && !seen.has(label)) {
      seen.add(label);
      out.push(label);
    }
  }
  return out;
}

export interface RightAiChatPaneProps {
  visible: boolean;
  graph: WhiteboardGraphState;
  activePoolAddress: string;
  walletAddress?: string | null;
  externalPromptRequest?: { text: string; seq: number } | null;
  externalPrompt?: { id: number; text: string } | null;
  prefillPrompt?: { id: number; text: string } | null;
  clearRequestSeq?: number;
  onTurnsCountChange?: (count: number) => void;
  onPlanApplied: (result: WhiteboardPlanResponse, prompt: string) => void;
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
  const turnSeqRef = useRef(0);
  const lastExternalReqSeqRef = useRef(0);
  const lastExternalIdRef = useRef(0);
  const lastPrefillIdRef = useRef(0);
  const lastClearSeqRef = useRef(clearRequestSeq);
  const endRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  // Latest-prop refs so submitPrompt stays referentially stable
  const graphRef = useRef(graph);
  const activePoolRef = useRef(activePoolAddress);
  const walletAddressRef = useRef(walletAddress);
  const turnsRef = useRef(turns);
  const localeRef = useRef(locale);
  const sessionIdRef = useRef(sessionId);
  const onPlanAppliedRef = useRef(onPlanApplied);
  const onRunSlashCommandRef = useRef(onRunSlashCommand);
  const onRunningChangeRef = useRef(onRunningChange);
  const onTurnsCountChangeRef = useRef(onTurnsCountChange);

  useEffect(() => {
    graphRef.current = graph;
    activePoolRef.current = activePoolAddress;
    walletAddressRef.current = walletAddress;
    turnsRef.current = turns;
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
        const rawTurns = window.localStorage.getItem(AI_CHAT_TURNS_STORAGE_KEY);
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
        // Ignore localStorage restrictions
      }
      hydratedChatRef.current = true;
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Persist AI chat turns to localStorage so reload never wipes active conversation
  useEffect(() => {
    if (!hydratedChatRef.current) return;
    try {
      if (turns.length === 0) {
        window.localStorage.removeItem(AI_CHAT_TURNS_STORAGE_KEY);
      } else {
        window.localStorage.setItem(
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

  const resetChatAndSession = useCallback(() => {
    setTurns([]);
    setErrorMsg(null);
    setSessionMenuOpen(false);
    persistSessionId("");
  }, [persistSessionId]);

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
    if (visible) {
      endRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [turns, activeTraceSteps, visible]);

  const submitPrompt = useCallback(
    async (rawPrompt: string, options?: { forceLlmRetry?: boolean }) => {
      const prompt = rawPrompt.trim();
      if (!prompt || submittingRef.current) return;
      const forceLlmRetry = options?.forceLlmRetry === true;

    // Zero-latency (<25ms) instant fast-path for explicit "/" slash commands & non-GenUI quick compare/whale prompts.
    // Never hijack Micro-App edit/evolution prompts when an active genui-app node exists on the board.
    const hasActiveGenUi = graphRef.current.nodes.some(
      (n) => n.kind === "genui-app"
    );
    const isGenUiEdit = hasActiveGenUi && isGenUiModificationPrompt(prompt);
    const instantCmd =
      parseSlashCommand(prompt) ??
      (isGenUiEdit ? null : detectInstantCommandFromNaturalPrompt(prompt));
    if (instantCmd && onRunSlashCommandRef.current) {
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
        text: typeof outcome === "string" && outcome.trim() ? outcome : fallbackReply,
        textVi: replyVi,
        textEn: replyEn,
        plannerSource: "local",
        timestamp: nowTime,
      };
      setTurns((prev) => [...prev.slice(-14), uTurn, aTurn]);
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    onRunningChangeRef.current?.(true);
    setErrorMsg(null);
    setInput("");
    setActiveTraceSteps([]);

    const conversationHistory = turnsRef.current.slice(-6).map((turn) => ({
      role: turn.role,
      content: turn.text,
    }));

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
      const sanitizedNodes = graphRef.current.nodes.filter(
        (n) => n.kind !== "new-tab" && n.kind !== "portfolio"
      );
      const validNodeIds = new Set(sanitizedNodes.map((n) => n.id));
      const sanitizedGraph: WhiteboardGraphState = {
        nodes: sanitizedNodes,
        edges: graphRef.current.edges.filter(
          (e) => validNodeIds.has(e.source) && validNodeIds.has(e.target)
        ),
      };

      const storeSnap = useWorkbenchStore.getState();
      const livePriceMap: Record<string, number> = {};
      for (const pos of Object.values(storeSnap.paperWallet.positions)) {
        if (!pos?.mint) continue;
        const tick = getMintTickSnapshot(pos.mint);
        if (tick.priceUsd !== null && tick.priceUsd > 0) {
          livePriceMap[pos.mint] = tick.priceUsd;
        }
      }
      const activePoolObj =
        (activePoolRef.current
          ? storeSnap.pools.find((p) => p.address === activePoolRef.current)
          : undefined) ?? storeSnap.pools[0];
      const activeMintTick = activePoolObj?.baseMint
        ? getMintTickSnapshot(activePoolObj.baseMint)
        : null;
      const activeSpotPriceUsd =
        activeMintTick &&
        activeMintTick.priceUsd !== null &&
        activeMintTick.priceUsd > 0
          ? activeMintTick.priceUsd
          : activePoolObj && activePoolObj.priceUsd > 0
            ? activePoolObj.priceUsd
            : undefined;
      const demoPortfolio = buildDemoWalletPortfolioSnapshot(
        storeSnap.paperWallet,
        storeSnap.pools,
        livePriceMap
      );

      const res = await fetch("/api/whiteboard-plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt,
          currentGraph: sanitizedGraph,
          activePoolAddress: activePoolRef.current || undefined,
          activeSpotPriceUsd,
          locale: localeRef.current,
          conversationHistory,
          sessionId: sessionIdRef.current || undefined,
          walletAddress: walletAddressRef.current || undefined,
          demoPortfolio,
          ...(forceLlmRetry ? { forceLlmRetry: true } : {}),
          stream: true,
        }),
      });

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

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const line of lines) {
            processLine(line);
          }
        }
        buffer += decoder.decode();
        if (buffer.trim()) {
          processLine(buffer);
        }
      } else {
        finalPayload = (await res.json()) as Partial<WhiteboardPlanResponse>;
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

      const result: WhiteboardPlanResponse = {
        reply:
          finalPayload.reply ||
          (localeRef.current === "vi"
            ? "Đã cập nhật không gian phân tích DaNeon."
            : "Updated the DaNeon quant workspace."),
        toolTrace: mergedTrace,
        newlyAddedNodeIds,
        nextGraph: finalPayload.nextGraph,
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

      onPlanAppliedRef.current(result, prompt);
      setActiveTraceSteps([]);

      turnSeqRef.current += 1;
      const aiTurn: PlannerTurn = {
        id: createUniqueTurnId("a", turnSeqRef.current),
        role: "assistant",
        text: result.reply,
        sourcePrompt: prompt,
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
      submittingRef.current = false;
      setSubmitting(false);
      onRunningChangeRef.current?.(false);
    }
  }, [persistSessionId]);

  // Trigger submission when Top Bar Quick-Ask or panels send externalPromptRequest
  useEffect(() => {
    if (!externalPromptRequest || !externalPromptRequest.text.trim()) return;
    if (externalPromptRequest.seq === lastExternalReqSeqRef.current) return;
    lastExternalReqSeqRef.current = externalPromptRequest.seq;

    let cancelled = false;
    void Promise.resolve().then(() => {
      if (!cancelled) {
        void submitPrompt(externalPromptRequest.text);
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
        void submitPrompt(externalPrompt.text);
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
    return pools.find((p) => p.address === activePoolAddress) ?? pools[0] ?? null;
  }, [pools, activePoolAddress]);

  const activePairLabel = activePool
    ? `${activePool.baseSymbol}/${activePool.quoteSymbol}`
    : "SOL/USDC";
  const activeBaseSymbol = activePool?.baseSymbol || "SOL";

  const walletShortLabel = walletAddress
    ? shortenSolanaAddress(walletAddress)
    : "toly.sol";

  const starterCards = useMemo(
    () => [
      {
        id: "multi-pool-3k",
        icon: Layers,
        title: t(
          "3 chiến lược $3K (lỗ tối đa $300)",
          "3 $3K Strategies ($300 Max Loss)"
        ),
        subtitle: t(
          "Quét Crypto LP + Vàng PAXG + USDC",
          "Scan Crypto LP + PAXG Gold + USDC"
        ),
        prompt: t(
          "Tôi có $3,000 muốn kiếm dòng tiền 30 ngày trên Solana nhưng không muốn lỗ quá $300 nếu thị trường sập — tự quét các pool uy tín đề xuất 3 phương án giúp tôi",
          "I have $3,000 for 30-day cashflow on Solana with a $300 max loss budget on a crash — scan trusted Crypto + RWA pools and propose 3 strategy options"
        ),
      },
      {
        id: "backtest-90d",
        icon: TrendingUp,
        title: t(
          `Backtest 90n thật: LP ${activeBaseSymbol} vs HODL`,
          `Real 90d Backtest: ${activeBaseSymbol} LP vs HODL`
        ),
        subtitle: t(
          "90 nến ngày thật CoinGecko Pro",
          "90 live CoinGecko Pro daily bars"
        ),
        prompt: t(
          `Backtest 90 ngày lịch sử thật CoinGecko Pro cho chiến lược LP ${activePairLabel} ±15% vốn $5,000 so với giữ Spot HODL`,
          `Run a real 90-day CoinGecko Pro historical backtest comparing $5,000 ${activePairLabel} ±15% CLMM LP vs Spot HODL`
        ),
      },
      {
        id: "wallet-surgery",
        icon: Wallet,
        title: walletAddress
          ? t(
              `Kiểm toán ví (${walletShortLabel})`,
              `Wallet Audit (${walletShortLabel})`
            )
          : t(
              "Kiểm toán & tái cân bằng ví",
              "Wallet Audit & Rebalance"
            ),
        subtitle: t(
          "Soi Token-2022, trượt giá & Trước → Sau",
          "Token-2022, slippage & Before → After"
        ),
        prompt: walletAddress
          ? t(
              `Kiểm toán & tái cân bằng ví thật ${walletAddress}: kiểm tra Token-2022, trượt giá thoát lệnh Jupiter và mô phỏng tái cân bằng Trước → Sau với Vàng PAXG + USDC`,
              `Run Wallet Surgery on ${walletAddress}: audit Token-2022 flags, Jupiter exit slippage, and simulate Before → After rebalance with PAXG Gold + USDC`
            )
          : t(
              "Kiểm toán & tái cân bằng ví thật toly.sol: kiểm tra Token-2022, trượt giá thoát lệnh Jupiter và mô phỏng tái cân bằng Trước → Sau với Vàng PAXG + USDC",
              "Run Wallet Surgery on toly.sol: audit Token-2022 flags, Jupiter exit slippage, and simulate Before → After rebalance with PAXG Gold + USDC"
            ),
      },
    ],
    [activeBaseSymbol, activePairLabel, walletAddress, walletShortLabel, t]
  );

  const handleComposerKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void submitPrompt(input);
    }
  };

  return (
    <div className="relative z-10 isolate flex min-h-0 flex-1 flex-col overflow-hidden bg-surface-0">
      {/* Conversation Feed */}
      <div
        className={`daneon-scroll min-h-0 flex-1 overflow-y-auto px-3.5 py-4 ${
          turns.length === 0 && !submitting ? "flex flex-col" : "space-y-3"
        }`}
      >
        {turns.length === 0 && !submitting ? (
          <div className="flex flex-1 flex-col justify-start pt-4">
            {/* Glowing Emblem */}
            <div className="mb-4 inline-flex h-11 w-11 items-center justify-center rounded-xl bg-gradient-to-br from-sky-400 to-blue-600 text-white shadow-[0_6px_24px_rgba(56,189,248,0.28)] ring-1 ring-white/20">
              <Sparkles className="h-5 w-5" aria-hidden="true" />
            </div>

            {/* Crisp Hero Copy */}
            <h2 className="text-[18px] font-bold leading-snug tracking-tight text-zinc-50">
              {t("Bạn muốn phân tích gì?", "What do you want to analyze?")}
            </h2>
            <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
              {t(
                "Dựng Micro-App định lượng, kiểm tra rủi ro on-chain hoặc mô phỏng luồng giao dịch Solana.",
                "Build interactive quant Micro-Apps, audit on-chain token risk, or simulate multi-protocol Solana flows."
              )}
            </p>

            {/* 3 Flagship 1-Click AI Starter Cards */}
            <div className="mt-5 flex flex-col gap-2">
              {starterCards.map((card) => {
                const Icon = card.icon;
                return (
                  <button
                    key={card.id}
                    type="button"
                    data-testid={`ai-starter-${card.id}`}
                    onClick={() => void submitPrompt(card.prompt)}
                    className="group flex items-center justify-between gap-2.5 rounded-xl border border-border bg-surface-1 px-3 py-2.5 text-left transition hover:border-accent/45 hover:bg-surface-2"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-accent/25 bg-accent/12 text-accent transition group-hover:border-accent/45 group-hover:bg-accent/20">
                        <Icon className="h-4 w-4" aria-hidden="true" />
                      </span>
                      <div className="min-w-0">
                        <div className="text-xs font-semibold leading-snug text-zinc-100">
                          {card.title}
                        </div>
                        <div className="mt-0.5 truncate text-[11px] text-zinc-400">
                          {card.subtitle}
                        </div>
                      </div>
                    </div>
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-border bg-surface-0 text-zinc-400 transition group-hover:border-accent/40 group-hover:text-accent">
                      <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                    </span>
                  </button>
                );
              })}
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
                    className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-border bg-surface-1 px-2.5 py-0.5 text-[11px] font-medium text-zinc-300 transition hover:border-border-focus hover:bg-surface-2 hover:text-zinc-100"
                  >
                    <MessageSquare
                      className="h-3 w-3 shrink-0 text-accent"
                      aria-hidden="true"
                    />
                    <span className="truncate">{sessionDisplayLabel}</span>
                    <ChevronDown
                      className={`h-3 w-3 shrink-0 text-zinc-400 transition-transform ${
                        sessionMenuOpen ? "rotate-180 text-accent" : ""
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
                          `Phiên hiện tại · ${Math.max(1, Math.ceil(turns.length / 2))} lượt hỏi`,
                          `Current session · ${Math.max(1, Math.ceil(turns.length / 2))} ${Math.ceil(turns.length / 2) === 1 ? "turn" : "turns"}`
                        )}
                      </div>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={resetChatAndSession}
                        className="mt-0.5 flex w-full items-center gap-1.5 rounded-[var(--radius-control)] px-2 py-1.5 text-left text-xs font-medium text-zinc-100 transition hover:bg-surface-3"
                      >
                        <Plus className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                        <span>{t("Bắt đầu phiên mới", "Start new session")}</span>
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
              const isDeterministicFastPath = Boolean(
                !isFallbackTurn &&
                  turn.plannerSource === "local" &&
                  turn.fallbackNotice?.tier === "composable-fallback"
              );
              const retryPrompt =
                turn.sourcePrompt ||
                (turnIdx > 0 && turns[turnIdx - 1]?.role === "user"
                  ? turns[turnIdx - 1].text
                  : undefined);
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
                    className={`max-w-[94%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed ${
                      turn.role === "user"
                        ? "rounded-br-md border border-accent/40 bg-[#1a1529] text-zinc-100"
                        : "rounded-bl-md border border-border bg-surface-1 text-zinc-200 shadow-sm"
                    }`}
                  >
                    <p className="whitespace-pre-wrap break-words">
                      {locale === "vi"
                        ? (turn.textVi ?? turn.text)
                        : (turn.textEn ?? turn.text)}
                    </p>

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
                          className={`daneon-disclosure mt-2 rounded-[var(--radius-control)] border px-2.5 py-1.5 text-[11px] ${
                            failCount > 0
                              ? "border-down/35 bg-down/[0.06]"
                              : "border-amber-400/35 bg-amber-400/[0.06]"
                          }`}
                        >
                          <summary className="font-medium text-zinc-200">
                            <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 tabular-nums">
                              {failCount > 0 && (
                                <span className="font-semibold text-down">
                                  {t(
                                    `🔴 ${failCount} rủi ro nghiêm trọng`,
                                    `🔴 ${failCount} critical ${failCount === 1 ? "risk" : "risks"}`
                                  )}
                                </span>
                              )}
                              {failCount > 0 && warnCount > 0 && (
                                <span aria-hidden="true" className="text-zinc-500">
                                  ·
                                </span>
                              )}
                              {warnCount > 0 && (
                                <span className="font-semibold text-amber-300">
                                  {t(
                                    `🟡 ${warnCount} lưu ý cần biết`,
                                    `🟡 ${warnCount} ${warnCount === 1 ? "warning" : "warnings"} to note`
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
                        className="daneon-disclosure mt-1.5 rounded-[var(--radius-control)] border border-amber-400/35 bg-amber-400/[0.06] px-2.5 py-1.5 text-[11px]"
                      >
                        <summary className="text-zinc-300">
                          <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
                            {turn.mathAudit && isSemanticMismatch ? (
                              <>
                                <AlertTriangle
                                  className="h-3 w-3 shrink-0 text-amber-300"
                                  aria-hidden="true"
                                />
                                <span className="truncate font-medium text-amber-300">
                                  {t("Chưa khớp đủ đề bài", "Spec Mismatch")}
                                </span>
                                <span aria-hidden="true" className="text-zinc-500">
                                  ·
                                </span>
                                <span className="shrink-0 font-mono text-zinc-300">
                                  {turn.mathAudit.checksPassed}/{turn.mathAudit.checksTotal}
                                </span>
                              </>
                            ) : turn.mathAudit && isMathVerified && isSemanticPartial ? (
                              <>
                                <AlertTriangle
                                  className="h-3 w-3 shrink-0 text-amber-300"
                                  aria-hidden="true"
                                />
                                <span className="truncate font-medium text-amber-300">
                                  {t(
                                    `Khớp một phần (${turn.mathAudit.checksPassed}/${turn.mathAudit.checksTotal})`,
                                    `Partial Match (${turn.mathAudit.checksPassed}/${turn.mathAudit.checksTotal})`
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
                          {turn.mathAudit && (
                            <div className="tabular-nums text-zinc-300">
                              {t(
                                `AST đã quét ${turn.mathAudit.boundaryPointsTested} điểm biên (0 NaN · 0 Infinity)${turn.mathAudit.repaired ? " · Đã tự sửa công thức" : ""}`,
                                `AST swept ${turn.mathAudit.boundaryPointsTested} boundary points (0 NaN · 0 Infinity)${turn.mathAudit.repaired ? " · Auto-repaired" : ""}`
                              )}
                            </div>
                          )}
                          {semantic && (
                            <div
                              className={`rounded-[var(--radius-control)] border px-2 py-1.5 ${
                                semantic.status === "exact"
                                  ? "border-up/25 bg-up/[0.06] text-up"
                                  : "border-amber-400/30 bg-amber-400/10 text-amber-200"
                              }`}
                            >
                              <div className="font-medium tabular-nums">
                                {t(
                                  `Khớp ngữ nghĩa đề bài: ${semantic.checksPassed}/${semantic.checksTotal}`,
                                  `Prompt Semantic Fidelity: ${semantic.checksPassed}/${semantic.checksTotal}`
                                )}
                              </div>
                              {semantic.missingProtocols.length > 0 && (
                                <div className="mt-0.5 font-mono text-[10.5px]">
                                  {t("Thiếu giao thức:", "Missing protocols:")}{" "}
                                  {semantic.missingProtocols.join(", ")}
                                </div>
                              )}
                              {semantic.missingParams.length > 0 && (
                                <div className="mt-0.5 font-mono text-[10.5px]">
                                  {t("Thiếu thông số:", "Missing params:")}{" "}
                                  {semantic.missingParams.join(", ")}
                                </div>
                              )}
                            </div>
                          )}
                          {turn.fallbackNotice?.isFallback &&
                            turn.fallbackNotice.reason && (
                              <div className="text-[10.5px] text-amber-200/90">
                                {t("Lý do dự phòng:", "Fallback reason:")}{" "}
                                {turn.fallbackNotice.reason}
                              </div>
                            )}
                          {toolPills.length > 0 && (
                            <div className="flex flex-wrap items-center gap-1">
                              {toolPills.map((pillLabel) => (
                                <span
                                  key={pillLabel}
                                  className="inline-flex items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-2 px-1.5 py-0.5 text-[11px] text-zinc-300"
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
                          {typeof turn.llmCallsUsed === "number" &&
                            turn.llmCallsUsed > 0 && (
                              <div className="font-mono text-[11px] tabular-nums text-zinc-500">
                                {turn.llmCallsUsed} LLM
                              </div>
                            )}
                        </div>
                      </details>
                    )}

                    <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500">
                      <span className="font-mono tabular-nums">{turn.timestamp}</span>
                      {turn.role === "assistant" && turn.plannerSource && (
                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          {!isDeterministicFastPath && (
                            <span
                              data-testid="chat-planner-source-badge"
                              className={`text-[11px] ${
                                isFallbackTurn ? "font-medium text-amber-300" : "text-zinc-400"
                              }`}
                            >
                              {turn.plannerSource === "llm" && !turn.fallbackNotice?.isFallback
                                ? "AI"
                                : isFallbackTurn
                                  ? turn.fallbackNotice?.tier === "composable-fallback"
                                    ? t("Dự phòng tổ hợp", "Composable Fallback")
                                    : t("Dự phòng cục bộ", "Local Fallback")
                                  : t("Tức thì", "Instant")}
                            </span>
                          )}
                          {turn.llmUsage && turn.llmUsage.totalTokens > 0 && (
                            <span
                              data-testid="chat-llm-usage-pill"
                              title={t(
                                `Ước tính: ${turn.llmUsage.promptTokens.toLocaleString("en-US")} in (${turn.llmUsage.cacheHitTokens.toLocaleString("en-US")} cache hit) · ${turn.llmUsage.completionTokens.toLocaleString("en-US")} out · ~$${turn.llmUsage.estimatedCostUsd.toFixed(4)} (${turn.llmUsage.model})`,
                                `Est.: ${turn.llmUsage.promptTokens.toLocaleString("en-US")} in (${turn.llmUsage.cacheHitTokens.toLocaleString("en-US")} cache hit) · ${turn.llmUsage.completionTokens.toLocaleString("en-US")} out · ~$${turn.llmUsage.estimatedCostUsd.toFixed(4)} (${turn.llmUsage.model})`
                              )}
                              className="rounded-[3px] border border-border bg-surface-2 px-1.5 py-0.2 font-mono text-[10px] tabular-nums text-zinc-400"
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
                                void submitPrompt(retryPrompt, { forceLlmRetry: true })
                              }
                              className="inline-flex h-5 cursor-pointer items-center gap-1 rounded-[var(--radius-control)] border border-amber-400/35 bg-amber-400/10 px-1.5 text-[10.5px] font-medium text-amber-200 transition-colors hover:border-amber-400/60 hover:bg-amber-400/20 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              <RotateCcw className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                              <span>{t("Thử lại AI", "Retry AI")}</span>
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}

            {/* Live Streaming Tool Trace */}
            {submitting && (
              <div className="rounded-2xl border border-border bg-surface-1 p-3 text-xs">
                <div className="flex items-center gap-2 text-zinc-200">
                  <Loader2
                    className="h-3.5 w-3.5 animate-spin text-accent"
                    aria-hidden="true"
                  />
                  <span className="font-medium">
                    {t("Đang phân tích on-chain...", "Analyzing on-chain...")}
                  </span>
                </div>
                {activeTraceSteps.length > 0 && (
                  <div className="mt-2 space-y-1 border-t border-border pt-2">
                    {activeTraceSteps.map((step) => (
                      <div
                        key={step.id}
                        className="flex items-center gap-1.5 text-[11px] text-zinc-300"
                      >
                        {step.status === "done" ? (
                          <CheckCircle2
                            className="h-3 w-3 shrink-0 text-accent"
                            aria-hidden="true"
                          />
                        ) : (
                          <Loader2
                            className="h-3 w-3 shrink-0 animate-spin text-accent"
                            aria-hidden="true"
                          />
                        )}
                        <span className="truncate">{step.label}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </>
        )}
        <div ref={endRef} />
      </div>

      {/* Inline Error Banner (429 rate-limit / network error) */}
      {errorMsg && (
        <div className="shrink-0 border-t border-border bg-surface-0 px-3 py-2">
          <PanelState
            compact
            status="error"
            title={errorMsg}
            onRetry={() => setErrorMsg(null)}
          />
        </div>
      )}

      {/* Solid Opaque Composer Dock (~72px when empty) */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submitPrompt(input);
        }}
        className="shrink-0 border-t border-border bg-surface-0 px-3 py-2"
      >
        <div className="@container overflow-hidden rounded-xl border border-border bg-surface-1 shadow-[0_6px_20px_rgba(0,0,0,0.4)] transition focus-within:border-accent/50">
          <div className="px-3 py-1.5">
            <textarea
              ref={inputRef}
              rows={input.includes("\n") || input.length > 42 ? 2 : 1}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleComposerKeyDown}
              disabled={submitting}
              placeholder={t(
                "Bạn muốn mình phân tích gì nào?",
                "What would you like me to analyze?"
              )}
              aria-label={t("Nhập câu hỏi hoặc lệnh AI", "Enter AI prompt or slash command")}
              className="block min-h-[22px] max-h-24 w-full resize-none bg-transparent text-xs leading-5 text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus-visible:outline-none disabled:opacity-60"
            />
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-border/70 bg-surface-0 px-2.5 py-1.5">
            <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
              <span className="inline-flex min-w-0 max-w-[120px] items-center gap-1.5 rounded-full border border-border bg-surface-2 px-2 py-0.5 font-mono text-[11px] text-zinc-300">
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-up" aria-hidden="true" />
                <span className="truncate">{activePairLabel}</span>
              </span>
              <a
                href="https://www.coingecko.com/en/api"
                target="_blank"
                rel="noopener noreferrer"
                data-testid="coingecko-attribution-link"
                title={t("Dữ liệu thị trường bởi CoinGecko API", "Market data by CoinGecko API")}
                className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border bg-surface-1 px-2 py-0.5 text-[11px] text-zinc-400 transition hover:border-border-focus hover:text-zinc-200"
              >
                <span>CoinGecko</span>
                <ExternalLink className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
              </a>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <span className="hidden font-mono text-[11px] text-zinc-500 @[340px]:inline">
                Quant AST
              </span>
              <button
                type="submit"
                disabled={submitting || input.trim().length === 0}
                title={t("Gửi (Enter)", "Send (Enter)")}
                aria-label={t("Gửi", "Send")}
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-accent-solid text-white transition hover:brightness-110 disabled:bg-surface-3 disabled:text-zinc-500"
              >
                {submitting ? (
                  <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                ) : (
                  <ArrowUp className="h-3 w-3" aria-hidden="true" />
                )}
              </button>
            </div>
          </div>
        </div>
      </form>
    </div>
  );
}
