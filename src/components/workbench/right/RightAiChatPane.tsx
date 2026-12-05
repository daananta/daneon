"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  CheckCircle2,
  ExternalLink,
  Loader2,
  Radar,
  Scale,
  ShieldCheck,
  Sparkles,
  Zap,
} from "lucide-react";
import { toast } from "sonner";
import type { PoolPreset } from "@/lib/types";
import type { GenUiMathAudit } from "@/lib/genui-engine";
import type {
  PreTradeCheckItem,
  PreTradeVerdictSummary,
} from "@/lib/solana-onchain";
import type { AgentToolStep, WhiteboardGraphState } from "@/whiteboard/types";
import {
  detectInstantCommandFromNaturalPrompt,
  parseSlashCommand,
  type ParsedSlashCommand,
} from "@/lib/commands";
import { useLanguage } from "@/lib/i18n";
import { PanelState } from "@/components/ui/PanelState";
import { UiTooltip } from "@/components/ui/Tooltip";

const HARNESS_SESSION_STORAGE_KEY = "daneon_harness_session_v1";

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
  mathAudit?: HarnessMathAudit | null;
  verdictChecklist?: PreTradeVerdictSummary | null;
}

interface PlannerTurn {
  id: string;
  role: "user" | "assistant";
  text: string;
  textVi?: string;
  textEn?: string;
  toolTrace?: AgentToolStep[];
  plannerSource?: "llm" | "local";
  newlyAddedCount?: number;
  sessionId?: string;
  llmCallsUsed?: number;
  mathAudit?: HarnessMathAudit | null;
  verdictChecklist?: PreTradeVerdictSummary | null;
  timestamp: string;
}

function isPreTradeVerdictSummary(val: unknown): val is PreTradeVerdictSummary {
  if (!val || typeof val !== "object") return false;
  const r = val as Record<string, unknown>;
  return (
    (r.level === "safe" || r.level === "caution" || r.level === "danger") &&
    typeof r.score === "number" &&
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

function extractMathAuditFromPayload(
  payload: Partial<WhiteboardPlanResponse>
): HarnessMathAudit | null {
  if (isHarnessMathAudit(payload.mathAudit)) {
    return payload.mathAudit;
  }
  const nodes = payload.nextGraph?.nodes;
  if (Array.isArray(nodes)) {
    for (let i = nodes.length - 1; i >= 0; i--) {
      const app = nodes[i]?.genUiApp as
        | (Record<string, unknown> & { mathAudit?: unknown })
        | undefined;
      if (app && isHarnessMathAudit(app.mathAudit)) {
        return app.mathAudit;
      }
    }
  }
  return null;
}

function formatToolPillLabel(step: AgentToolStep): string {
  const tool = (step.tool || "").toLowerCase();
  const label = (step.label || "").trim();
  if (tool.includes("compute_quant_math") || tool.includes("quant")) {
    return "Quant Math";
  }
  if (tool.includes("verify_formula") || tool.includes("math_verifier")) {
    return "AST Verifier";
  }
  if (tool.includes("coingecko") || tool.includes("pool") || tool.includes("market")) {
    return "CoinGecko Pro";
  }
  if (tool.includes("solana") || tool.includes("token") || tool.includes("wallet")) {
    return "Solana RPC";
  }
  if (tool.includes("jupiter") || tool.includes("swap")) {
    return "Jupiter v6";
  }
  return label || step.tool;
}

function getUniqueToolPills(steps: AgentToolStep[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const step of steps) {
    const label = formatToolPillLabel(step);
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
  const [input, setInput] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [turns, setTurns] = useState<PlannerTurn[]>([]);
  const [activeTraceSteps, setActiveTraceSteps] = useState<AgentToolStep[]>([]);
  const [sessionId, setSessionId] = useState<string>("");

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

  // Hydrate persistent Agent Harness sessionId from sessionStorage asynchronously (SSR-safe)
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
    });
    return () => {
      cancelled = true;
    };
  }, []);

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
    persistSessionId("");
  }, [persistSessionId]);

  useEffect(() => {
    if (visible) {
      endRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [turns, activeTraceSteps, visible]);

  const submitPrompt = useCallback(async (rawPrompt: string) => {
    const prompt = rawPrompt.trim();
    if (!prompt || submittingRef.current) return;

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
      const nowTime = new Date().toLocaleTimeString("en-US", {
        hour: "2-digit",
        minute: "2-digit",
      });
      turnSeqRef.current += 1;
      const uTurn: PlannerTurn = {
        id: `u-${turnSeqRef.current}`,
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
        id: `a-${turnSeqRef.current}`,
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
      id: `u-${turnSeqRef.current}`,
      role: "user",
      text: prompt,
      timestamp: new Date().toLocaleTimeString("en-US", {
        hour: "2-digit",
        minute: "2-digit",
      }),
    };
    setTurns((prev) => [...prev.slice(-15), userTurn]);

    try {
      const sanitizedNodes = graphRef.current.nodes.filter(
        (n) => n.kind !== "new-tab"
      );
      const validNodeIds = new Set(sanitizedNodes.map((n) => n.id));
      const sanitizedGraph: WhiteboardGraphState = {
        nodes: sanitizedNodes,
        edges: graphRef.current.edges.filter(
          (e) => validNodeIds.has(e.source) && validNodeIds.has(e.target)
        ),
      };

      const res = await fetch("/api/whiteboard-plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt,
          currentGraph: sanitizedGraph,
          activePoolAddress: activePoolRef.current || undefined,
          conversationHistory,
          sessionId: sessionIdRef.current || undefined,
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

      const mathAudit = extractMathAuditFromPayload(finalPayload);
      const verdictChecklist = isPreTradeVerdictSummary(
        finalPayload.verdictChecklist
      )
        ? finalPayload.verdictChecklist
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
        mathAudit,
        verdictChecklist,
      };

      onPlanAppliedRef.current(result, prompt);
      setActiveTraceSteps([]);

      turnSeqRef.current += 1;
      const aiTurn: PlannerTurn = {
        id: `a-${turnSeqRef.current}`,
        role: "assistant",
        text: result.reply,
        toolTrace: mergedTrace,
        plannerSource: result.plannerSource,
        newlyAddedCount: newlyAddedNodeIds.length,
        sessionId: nextSessionId,
        llmCallsUsed,
        mathAudit,
        verdictChecklist,
        timestamp: new Date().toLocaleTimeString("en-US", {
          hour: "2-digit",
          minute: "2-digit",
        }),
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

  const handleComposerKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void submitPrompt(input);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-surface-1">
      {/* Conversation Feed */}
      <div
        className={`daneon-scroll min-h-0 flex-1 overflow-y-auto p-3 ${
          turns.length === 0 && !submitting ? "flex flex-col" : "space-y-3"
        }`}
      >
        {turns.length === 0 && !submitting ? (
          <div className="flex flex-1 flex-col items-center justify-center px-4 text-center">
            <div className="w-full max-w-[292px] space-y-3">
              <div className="mx-auto flex h-9 w-9 items-center justify-center rounded-full border border-border bg-surface-2">
                <Sparkles className="h-4 w-4 text-accent" aria-hidden="true" />
              </div>
              <div className="space-y-1.5">
                <h2 className="text-sm font-semibold tracking-tight text-zinc-100">
                  {t("Trợ lý Generative UI DaNeon", "DaNeon Generative UI")}
                </h2>
                <p className="text-xs leading-relaxed text-zinc-400">
                  {t(
                    "Hỏi ngắn về độ an toàn, chiến lược LP/Spot hoặc chọn nhanh một lối tắt bên dưới để dựng Micro-App kiểm chứng toán học.",
                    "Ask a quick safety or LP/Spot strategy question, or pick a shortcut below to launch a math-verified Micro-App."
                  )}
                </p>
              </div>
            </div>
          </div>
        ) : (
          <>
            {turns.length > 0 && sessionId && (
              <div className="flex items-center justify-between gap-2">
                <UiTooltip
                  side="bottom"
                  content={t(
                    `Phiên Agent Harness: ${sessionId}`,
                    `Agent Harness Session: ${sessionId}`
                  )}
                >
                  <span
                    data-testid="harness-session-pill"
                    className="inline-flex items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] text-zinc-400"
                  >
                    <span>Session</span>
                    <span className="text-zinc-300">{sessionId.slice(0, 8)}</span>
                  </span>
                </UiTooltip>
              </div>
            )}

            {turns.map((turn) => {
              const toolPills =
                turn.toolTrace && turn.toolTrace.length > 0
                  ? getUniqueToolPills(turn.toolTrace)
                  : [];
              const verdict = turn.verdictChecklist ?? null;
              const showAuditDisclosure =
                Boolean(turn.mathAudit?.verified) || toolPills.length > 0;

              return (
                <div
                  key={turn.id}
                  className={`flex flex-col ${
                    turn.role === "user" ? "items-end" : "items-start"
                  }`}
                >
                  <div
                    className={`max-w-[94%] rounded-[var(--radius-panel)] px-3 py-2 text-xs leading-relaxed ${
                      turn.role === "user"
                        ? "border border-border-focus/40 bg-accent/10 text-zinc-100"
                        : "border border-border bg-surface-2 text-zinc-200"
                    }`}
                  >
                    <p className="whitespace-pre-wrap break-words">
                      {locale === "vi"
                        ? (turn.textVi ?? turn.text)
                        : (turn.textEn ?? turn.text)}
                    </p>

                    {/* Collapsible 5-Criteria Verdict Summary (zero essay clutter when closed) */}
                    {turn.role === "assistant" && verdict && (() => {
                      const warnCount =
                        typeof verdict.warnCount === "number"
                          ? verdict.warnCount
                          : verdict.checks.filter((c) => c.status === "warn").length;
                      const failCount = verdict.failedCount;
                      return (
                        <details
                          data-testid="chat-criteria-summary"
                          className="daneon-disclosure mt-2 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2.5 py-1.5 text-[11px]"
                        >
                          <summary className="font-medium text-zinc-200">
                            <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 tabular-nums">
                              {failCount === 0 && warnCount === 0 ? (
                                <span className="text-up">
                                  {t(
                                    `✓ Đạt ${verdict.passedCount}/${verdict.totalCount} tiêu chí`,
                                    `✓ Passed ${verdict.passedCount}/${verdict.totalCount}`
                                  )}
                                </span>
                              ) : failCount > 0 ? (
                                <>
                                  <span className="text-up">
                                    {t(
                                      `✓ Đạt ${verdict.passedCount}/${verdict.totalCount}`,
                                      `✓ Passed ${verdict.passedCount}/${verdict.totalCount}`
                                    )}
                                  </span>
                                  <span aria-hidden="true" className="text-zinc-500">
                                    ·
                                  </span>
                                  <span className="text-down">
                                    {t(
                                      `✗ Không đạt ${failCount}`,
                                      `✗ Failed ${failCount}`
                                    )}
                                  </span>
                                  {warnCount > 0 && (
                                    <>
                                      <span aria-hidden="true" className="text-zinc-500">
                                        ·
                                      </span>
                                      <span className="text-amber-300">
                                        ⚠ {warnCount}
                                      </span>
                                    </>
                                  )}
                                </>
                              ) : (
                                <>
                                  <span className="text-up">
                                    {t(
                                      `✓ Đạt ${verdict.passedCount}/${verdict.totalCount}`,
                                      `✓ Passed ${verdict.passedCount}/${verdict.totalCount}`
                                    )}
                                  </span>
                                  <span aria-hidden="true" className="text-zinc-500">
                                    ·
                                  </span>
                                  <span className="text-amber-300">
                                    {t(
                                      `⚠ Lưu ý ${warnCount}`,
                                      `⚠ ${warnCount} warning${warnCount > 1 ? "s" : ""}`
                                    )}
                                  </span>
                                </>
                              )}
                            </span>
                          </summary>
                          <ul className="mt-2 space-y-1.5 border-t border-border pt-2">
                            {verdict.checks.map((item: PreTradeCheckItem) => {
                              const isPass = item.status === "pass";
                              const isWarn = item.status === "warn";
                              return (
                                <li
                                  key={item.id}
                                  className="flex items-start gap-1.5 text-[11px] leading-snug"
                                >
                                  <span
                                    aria-hidden="true"
                                    className={
                                      isPass
                                        ? "shrink-0 font-semibold text-up"
                                        : isWarn
                                          ? "shrink-0 font-semibold text-amber-300"
                                          : "shrink-0 font-semibold text-down"
                                    }
                                  >
                                    {isPass ? "✓" : isWarn ? "⚠" : "✗"}
                                  </span>
                                  <div className="min-w-0 flex-1">
                                    <span className="font-medium text-zinc-200">
                                      {locale === "vi" ? item.labelVi : item.labelEn}:
                                    </span>{" "}
                                    <span className="text-zinc-400">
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

                    {/* Compact Collapsible Math & Audit Disclosure (replaces noisy bottom tool chips) */}
                    {turn.role === "assistant" && showAuditDisclosure && (
                      <details
                        data-testid="chat-math-verified-badge"
                        className="daneon-disclosure mt-1.5 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2.5 py-1.5 text-[11px]"
                      >
                        <summary className="text-zinc-300">
                          <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
                            {turn.mathAudit?.verified ? (
                              <>
                                <ShieldCheck
                                  className="h-3 w-3 shrink-0 text-up"
                                  aria-hidden="true"
                                />
                                <span className="truncate font-medium text-up">
                                  {t(
                                    `Kiểm chứng toán (${turn.mathAudit.checksPassed}/${turn.mathAudit.checksTotal})`,
                                    `Math Verified (${turn.mathAudit.checksPassed}/${turn.mathAudit.checksTotal})`
                                  )}
                                </span>
                                <span aria-hidden="true" className="text-zinc-500">
                                  ·
                                </span>
                                <span className="shrink-0 text-zinc-400">
                                  {t("Chi tiết", "Details")}
                                </span>
                              </>
                            ) : (
                              <span className="truncate text-zinc-400">
                                {t(
                                  `Chi tiết kiểm tra (${toolPills.length} nguồn)`,
                                  `Audit details (${toolPills.length} sources)`
                                )}
                              </span>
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
                          {turn.sessionId && (
                            <div className="font-mono text-[11px] tabular-nums text-zinc-500">
                              Session {turn.sessionId.slice(0, 8)}
                              {typeof turn.llmCallsUsed === "number" &&
                              turn.llmCallsUsed > 0
                                ? ` · ${turn.llmCallsUsed} LLM`
                                : ""}
                            </div>
                          )}
                        </div>
                      </details>
                    )}

                    <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-zinc-500">
                      <span className="font-mono tabular-nums">{turn.timestamp}</span>
                      {turn.role === "assistant" && turn.plannerSource && (
                        <span className="font-mono text-[11px] text-zinc-400">
                          {turn.plannerSource === "llm" ? "AI" : "Instant"}
                          {typeof turn.newlyAddedCount === "number" &&
                          turn.newlyAddedCount > 0
                            ? ` · +${turn.newlyAddedCount}`
                            : ""}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}

            {/* Live Streaming Tool Trace */}
            {submitting && (
              <div className="rounded-[var(--radius-panel)] border border-border bg-surface-2 p-2.5 text-xs">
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

      {/* 4 One-Click Shortcut Chips + Composer + CoinGecko API Attribution */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submitPrompt(input);
        }}
        className="shrink-0 border-t border-border bg-surface-1 p-2.5"
      >
        <div
          data-testid="ai-quick-chips"
          className="mb-2 flex flex-wrap items-center gap-1.5"
        >
          <button
            type="button"
            data-testid="ai-chip-verdict"
            disabled={submitting}
            onClick={() =>
              void submitPrompt(
                t(
                  "Vào $2,000 con này an toàn không?",
                  "Is $2,000 into this safe?"
                )
              )
            }
            className="inline-flex items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-2 px-2 py-1 text-[11px] font-medium text-zinc-200 transition hover:border-border-focus hover:bg-surface-3 hover:text-white disabled:opacity-50"
          >
            <Zap className="h-3 w-3 shrink-0 text-accent" aria-hidden="true" />
            <span>{t("Phán quyết nhanh", "Quick Verdict")}</span>
          </button>

          <button
            type="button"
            data-testid="ai-chip-compare"
            disabled={submitting}
            onClick={() => void submitPrompt("/compare $SOL $ETH $JUP")}
            className="inline-flex items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-2 px-2 py-1 text-[11px] font-medium text-zinc-200 transition hover:border-border-focus hover:bg-surface-3 hover:text-white disabled:opacity-50"
          >
            <Scale className="h-3 w-3 shrink-0 text-accent" aria-hidden="true" />
            <span>{t("So sánh 3 coin", "Compare 3 Coins")}</span>
          </button>

          <button
            type="button"
            data-testid="ai-chip-whale"
            disabled={submitting}
            onClick={() => void submitPrompt("/whale")}
            className="inline-flex items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-2 px-2 py-1 text-[11px] font-medium text-zinc-200 transition hover:border-border-focus hover:bg-surface-3 hover:text-white disabled:opacity-50"
          >
            <Radar className="h-3 w-3 shrink-0 text-accent" aria-hidden="true" />
            <span>{t("Cá voi & Nến đột biến", "Whales & Spikes")}</span>
          </button>

          <button
            type="button"
            data-testid="ai-chip-microapp"
            disabled={submitting}
            onClick={() => {
              const starter = t(
                "Mô phỏng chiến lược LP $5,000 biên độ ±15% trong 30 ngày, tính IL & so sánh HODL",
                "Simulate a $5,000 ±15% 30d CLMM LP strategy with IL vs HODL"
              );
              setInput(starter);
              requestAnimationFrame(() => {
                const el = inputRef.current;
                if (el) {
                  el.focus();
                  el.setSelectionRange(0, starter.length);
                }
              });
            }}
            className="inline-flex items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-2 px-2 py-1 text-[11px] font-medium text-zinc-200 transition hover:border-border-focus hover:bg-surface-3 hover:text-white disabled:opacity-50"
          >
            <Sparkles className="h-3 w-3 shrink-0 text-accent" aria-hidden="true" />
            <span>{t("Tạo Micro-App bằng AI", "Build AI Micro-App")}</span>
          </button>
        </div>

        <div className="flex items-end gap-2 rounded-[var(--radius-panel)] border border-border bg-surface-2 p-2 focus-within:border-border-focus">
          <textarea
            ref={inputRef}
            rows={2}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleComposerKeyDown}
            disabled={submitting}
            placeholder={t(
              "Hỏi chiến lược Solana hoặc gõ /compare, /whale...",
              "Ask a Solana quant question or type /compare, /whale..."
            )}
            aria-label={t("Nhập câu hỏi hoặc lệnh AI", "Enter AI prompt or slash command")}
            className="min-h-[42px] max-h-28 min-w-0 flex-1 resize-none bg-transparent text-xs leading-relaxed text-zinc-100 placeholder:text-zinc-500 focus:outline-none disabled:opacity-60"
          />
          <button
            type="submit"
            disabled={submitting || input.trim().length === 0}
            title={t("Gửi (Enter)", "Send (Enter)")}
            aria-label={t("Gửi", "Send")}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-control)] bg-accent text-zinc-950 transition hover:bg-sky-300 disabled:bg-surface-3 disabled:text-zinc-500"
          >
            {submitting ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <ArrowUp className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
        </div>

        <div className="mt-2 flex items-center justify-between gap-2 px-0.5 text-[11px] text-zinc-500">
          <a
            href="https://www.coingecko.com/en/api"
            target="_blank"
            rel="noopener noreferrer"
            data-testid="coingecko-attribution-link"
            className="inline-flex min-w-0 items-center gap-1 truncate text-zinc-400 transition hover:text-zinc-200"
          >
            <span className="truncate">
              {t("Dữ liệu thị trường bởi CoinGecko API", "Market data by CoinGecko API")}
            </span>
            <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
          </a>
          <span className="shrink-0 font-mono text-[11px] text-zinc-500">
            Solana RPC
          </span>
        </div>
      </form>
    </div>
  );
}
