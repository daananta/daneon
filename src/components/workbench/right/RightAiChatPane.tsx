"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  CheckCircle2,
  Loader2,
  Sparkles,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import type { PoolPreset } from "@/lib/types";
import type { AgentToolStep, WhiteboardGraphState } from "@/whiteboard/types";
import {
  detectInstantCommandFromNaturalPrompt,
  parseSlashCommand,
  type ParsedSlashCommand,
} from "@/lib/commands";
import { useLanguage } from "@/lib/i18n";
import { PanelState } from "@/components/ui/PanelState";

export interface WhiteboardPlanResponse {
  reply: string;
  toolTrace: AgentToolStep[];
  newlyAddedNodeIds?: string[];
  nextGraph: WhiteboardGraphState;
  action?: string;
  suggestedPreset?: PoolPreset;
  filterQuery?: string;
  plannerSource: "llm" | "local";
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
  timestamp: string;
}

export interface RightAiChatPaneProps {
  visible: boolean;
  graph: WhiteboardGraphState;
  activePoolAddress: string;
  externalPrompt?: { id: number; text: string } | null;
  prefillPrompt?: { id: number; text: string } | null;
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
  externalPrompt,
  prefillPrompt,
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

  const submittingRef = useRef(false);
  const turnSeqRef = useRef(0);
  const lastExternalIdRef = useRef(0);
  const lastPrefillIdRef = useRef(0);
  const endRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  // Latest-prop refs so submitAiPrompt stays referentially stable
  const graphRef = useRef(graph);
  const activePoolRef = useRef(activePoolAddress);
  const turnsRef = useRef(turns);
  const localeRef = useRef(locale);
  const onPlanAppliedRef = useRef(onPlanApplied);
  const onRunSlashCommandRef = useRef(onRunSlashCommand);
  const onRunningChangeRef = useRef(onRunningChange);

  useEffect(() => {
    graphRef.current = graph;
    activePoolRef.current = activePoolAddress;
    turnsRef.current = turns;
    localeRef.current = locale;
    onPlanAppliedRef.current = onPlanApplied;
    onRunSlashCommandRef.current = onRunSlashCommand;
    onRunningChangeRef.current = onRunningChange;
  });

  useEffect(() => {
    if (visible) {
      endRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [turns, activeTraceSteps, visible]);

  const submitPrompt = useCallback(async (rawPrompt: string) => {
    const prompt = rawPrompt.trim();
    if (!prompt || submittingRef.current) return;

    // Zero-latency (<25ms) instant fast-path for slash commands & direct compare/whale prompts
    const instantCmd =
      parseSlashCommand(prompt) ?? detectInstantCommandFromNaturalPrompt(prompt);
    if (instantCmd && onRunSlashCommandRef.current) {
      setErrorMsg(null);
      setInput("");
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
      const res = await fetch("/api/whiteboard-plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt,
          currentGraph: graphRef.current,
          activePoolAddress: activePoolRef.current || undefined,
          conversationHistory,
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
  }, []);

  // Trigger submission when presets / Wallet Simulate / panels send externalPrompt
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
      <div className="daneon-scroll min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        {turns.length === 0 && !submitting ? (
          <div className="flex h-full flex-col justify-between py-2">
            <div className="space-y-2.5 rounded-[var(--radius-panel)] border border-border bg-surface-2 p-3">
              <div className="flex items-center gap-2 text-xs font-semibold text-zinc-100">
                <Sparkles className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                <span>{t("Trợ lý định lượng DaNeon", "DaNeon Quant Copilot")}</span>
              </div>
              <p className="text-xs leading-relaxed text-zinc-400">
                {t(
                  "Hỏi phân tích LP, Kamino vay/thanh lý, kiểm toán Token-2022 hoặc dựng Micro-App tùy biến trực tiếp trên giao diện.",
                  "Ask for LP strategies, Kamino borrow/liquidation risk, Token-2022 audits, or bespoke GenUI micro-apps."
                )}
              </p>
              <div className="border-t border-border pt-2 font-mono text-[11px] leading-relaxed text-zinc-400">
                <span className="text-zinc-300">/compare $SOL $ETH $JUP</span>
                {" · "}
                <span className="text-zinc-300">/whale $SOL</span>
                {" · "}
                <span className="text-zinc-300">/ai-meme</span>
              </div>
            </div>
          </div>
        ) : (
          <>
            {turns.length > 0 && (
              <div className="flex items-center justify-end">
                <button
                  type="button"
                  onClick={() => {
                    setTurns([]);
                    setErrorMsg(null);
                  }}
                  title={t("Xóa hội thoại", "Clear chat")}
                  aria-label={t("Xóa hội thoại", "Clear chat")}
                  className="inline-flex items-center gap-1 rounded-[var(--radius-control)] px-2 py-1 text-[11px] text-zinc-400 transition hover:bg-surface-2 hover:text-zinc-100"
                >
                  <Trash2 className="h-3 w-3" aria-hidden="true" />
                  <span>{t("Xóa", "Clear")}</span>
                </button>
              </div>
            )}

            {turns.map((turn) => (
              <div
                key={turn.id}
                className={`flex flex-col ${
                  turn.role === "user" ? "items-end" : "items-start"
                }`}
              >
                <div
                  className={`max-w-[92%] rounded-[var(--radius-panel)] px-3 py-2 text-xs leading-relaxed ${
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

                  {turn.toolTrace && turn.toolTrace.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1 border-t border-border pt-2">
                      {turn.toolTrace.map((step) => (
                        <span
                          key={step.id}
                          className="inline-flex items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-1 px-1.5 py-0.5 text-[11px] text-zinc-300"
                        >
                          <CheckCircle2
                            className="h-3 w-3 shrink-0 text-accent"
                            aria-hidden="true"
                          />
                          <span className="max-w-[200px] truncate">{step.label}</span>
                        </span>
                      ))}
                    </div>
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
            ))}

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

      {/* Composer */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submitPrompt(input);
        }}
        className="shrink-0 border-t border-border bg-surface-1 p-2.5"
      >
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
      </form>
    </div>
  );
}
