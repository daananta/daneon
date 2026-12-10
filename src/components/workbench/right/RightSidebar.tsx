"use client";

import { useEffect, useState } from "react";
import { MessageSquare, Plus, X } from "lucide-react";
import type { WhiteboardGraphState } from "@/whiteboard/types";
import type { ParsedSlashCommand } from "@/lib/commands";
import type { PinnedElementContext } from "@/lib/genui/types";
import { useLanguage } from "@/lib/i18n";
import {
  RightAiChatPane,
  type WhiteboardPlanResponse,
} from "./RightAiChatPane";

export type { WhiteboardPlanResponse };

export interface RightSidebarProps {
  open: boolean;
  onClose: () => void;
  graph: WhiteboardGraphState;
  activePoolAddress: string;
  walletAddress?: string | null;
  externalPromptRequest?: { text: string; seq: number } | null;
  externalPrompt?: {
    id: number;
    text: string;
    pinnedTarget?: PinnedElementContext | null;
  } | null;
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
      id="daneon-ai-sidebar"
      data-testid="right-ai-sidebar"
      data-state={open ? "open" : "closed"}
      aria-label={t("Trợ lý", "Assistant")}
      aria-hidden={!open}
      inert={!open}
      className="daneon-ai-drawer shrink-0"
    >
      <div className="daneon-ai-drawer-inner">
        {/* Clean Minimal Assistant Header — 36px height aligned with Dockview tabs & Swap header */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-surface-0 px-4">
        <div className="flex min-w-0 items-center gap-2">
          <MessageSquare className="h-3.5 w-3.5 shrink-0 text-zinc-400" aria-hidden="true" />
          <span className="truncate text-xs font-semibold tracking-tight text-zinc-100">
            {t("Trợ lý", "Assistant")}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            data-testid="ai-sidebar-clear-btn"
            disabled={turnsCount === 0}
            onClick={() => setClearRequestSeq((prev) => prev + 1)}
            title={t("Phiên mới", "New chat")}
            aria-label={t("Phiên mới", "New chat")}
            className="inline-flex h-7 w-7 items-center justify-center rounded-[var(--radius-control)] text-zinc-400 transition hover:bg-surface-2 hover:text-zinc-100 disabled:pointer-events-none disabled:opacity-35"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
          </button>

          <button
            type="button"
            data-testid="ai-sidebar-close-btn"
            onClick={onClose}
            title={t("Đóng trợ lý", "Close assistant")}
            aria-label={t("Đóng trợ lý", "Close assistant")}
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
      </div>
    </aside>
  );
}
