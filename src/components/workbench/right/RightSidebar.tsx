"use client";

import { useEffect, useState } from "react";
import { Plus, Sparkles, X } from "lucide-react";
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
  walletAddress?: string | null;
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
  walletAddress = null,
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
          ? "relative z-20 flex h-full w-[316px] max-w-[38vw] shrink-0 flex-col overflow-hidden border-l border-border bg-surface-0 xl:w-[348px]"
          : "hidden"
      }
    >
      {/* Clean Minimal DaNeon AI Header — 36px height aligned with Dockview tabs & Swap header */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border bg-surface-0/95 px-3 backdrop-blur-sm">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-accent/15 text-accent ring-1 ring-accent/30">
            <Sparkles className="h-3 w-3" aria-hidden="true" />
          </span>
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
            title={t("Cuộc trò chuyện mới", "New conversation")}
            aria-label={t("Cuộc trò chuyện mới", "New conversation")}
            className="inline-flex h-7 w-7 items-center justify-center rounded-[var(--radius-control)] text-zinc-400 transition hover:bg-surface-2 hover:text-zinc-100 disabled:pointer-events-none disabled:opacity-35"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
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
        walletAddress={walletAddress}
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
