"use client";

import { useEffect, useState } from "react";
import { Sparkles, Trash2, X } from "lucide-react";
import type { WhiteboardGraphState } from "@/whiteboard/types";
import type { ParsedSlashCommand } from "@/lib/commands";
import type { RightSidebarTab } from "@/store/workbenchStore";
import { useLanguage } from "@/lib/i18n";
import {
  RightAiChatPane,
  type WhiteboardPlanResponse,
} from "./RightAiChatPane";

export type { RightSidebarTab, WhiteboardPlanResponse };

export interface RightSidebarProps {
  open: boolean;
  onClose: () => void;
  graph: WhiteboardGraphState;
  activePoolAddress: string;
  externalPromptRequest?: { text: string; seq: number } | null;
  externalPrompt?: { id: number; text: string } | null;
  prefillPrompt?: { id: number; text: string } | null;
  onPlanApplied: (result: WhiteboardPlanResponse, prompt: string) => void;
  onRunSlashCommand?: (cmd: ParsedSlashCommand) => string | boolean | void;
  onRunningChange?: (running: boolean) => void;
}

export function RightSidebar({
  open,
  onClose,
  graph,
  activePoolAddress,
  externalPromptRequest,
  externalPrompt,
  prefillPrompt,
  onPlanApplied,
  onRunSlashCommand,
  onRunningChange,
}: RightSidebarProps) {
  const { t } = useLanguage();
  const [clearRequestSeq, setClearRequestSeq] = useState(0);
  const [turnsCount, setTurnsCount] = useState(0);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  return (
    <aside
      data-testid="right-ai-sidebar"
      aria-label={t("Trợ lý DaNeon AI", "DaNeon AI Copilot")}
      aria-hidden={!open}
      className={
        open
          ? "relative z-20 flex h-full w-[336px] max-w-[42vw] shrink-0 flex-col overflow-hidden border-l border-border bg-surface-1 xl:w-[356px]"
          : "hidden"
      }
    >
      {/* Dedicated DaNeon AI Header */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border bg-surface-0 px-3">
        <div className="flex min-w-0 items-center gap-2">
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
          <span className="truncate text-xs font-semibold tracking-tight text-zinc-100">
            DaNeon AI
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            data-testid="ai-sidebar-clear-btn"
            disabled={turnsCount === 0}
            onClick={() => setClearRequestSeq((prev) => prev + 1)}
            title={t("Xóa hội thoại & đặt lại phiên", "Clear chat & reset session")}
            aria-label={t("Xóa hội thoại & đặt lại phiên", "Clear chat & reset session")}
            className="inline-flex h-7 w-7 items-center justify-center rounded-[var(--radius-control)] text-zinc-400 transition hover:bg-surface-2 hover:text-zinc-100 disabled:pointer-events-none disabled:opacity-35"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          <button
            type="button"
            data-testid="ai-sidebar-close-btn"
            onClick={onClose}
            title={t("Ẩn DaNeon AI", "Close DaNeon AI")}
            aria-label={t("Ẩn DaNeon AI", "Close DaNeon AI")}
            className="inline-flex h-7 w-7 items-center justify-center rounded-[var(--radius-control)] text-zinc-400 transition hover:bg-surface-2 hover:text-zinc-100"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Dedicated AI Copilot Pane (always mounted so chat turns persist across close/open) */}
      <RightAiChatPane
        visible={open}
        graph={graph}
        activePoolAddress={activePoolAddress}
        externalPromptRequest={externalPromptRequest}
        externalPrompt={externalPrompt}
        prefillPrompt={prefillPrompt}
        clearRequestSeq={clearRequestSeq}
        onTurnsCountChange={setTurnsCount}
        onPlanApplied={onPlanApplied}
        onRunSlashCommand={onRunSlashCommand}
        onRunningChange={onRunningChange}
      />
    </aside>
  );
}
