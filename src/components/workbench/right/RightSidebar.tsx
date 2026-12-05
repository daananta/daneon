"use client";

import * as Tabs from "@radix-ui/react-tabs";
import { Bookmark, Sparkles, X } from "lucide-react";
import type { DecisionLogEntry, SolanaPool } from "@/lib/types";
import type { WhiteboardGraphState } from "@/whiteboard/types";
import type { ParsedSlashCommand } from "@/lib/commands";
import type { RightSidebarTab } from "@/store/workbenchStore";
import { useLanguage } from "@/lib/i18n";
import {
  RightAiChatPane,
  type WhiteboardPlanResponse,
} from "./RightAiChatPane";
import { RightSavedPane } from "./RightSavedPane";

export type { RightSidebarTab, WhiteboardPlanResponse };

export interface RightSidebarProps {
  open: boolean;
  activeTab: RightSidebarTab;
  onTabChange: (tab: RightSidebarTab) => void;
  onClose: () => void;
  graph: WhiteboardGraphState;
  activePoolAddress: string;
  activePool: SolanaPool | null;
  pools: SolanaPool[];
  externalPrompt?: { id: number; text: string } | null;
  prefillPrompt?: { id: number; text: string } | null;
  onPlanApplied: (result: WhiteboardPlanResponse, prompt: string) => void;
  onRunSlashCommand?: (cmd: ParsedSlashCommand) => string | boolean | void;
  onRunningChange?: (running: boolean) => void;
  decisionLog: DecisionLogEntry[];
  onSaveQuickTrade?: () => void;
  onRemovePaperTrade: (id: string) => void;
  onClearPaperTrades: () => void;
}

export function RightSidebar({
  open,
  activeTab,
  onTabChange,
  onClose,
  graph,
  activePoolAddress,
  activePool,
  pools,
  externalPrompt,
  prefillPrompt,
  onPlanApplied,
  onRunSlashCommand,
  onRunningChange,
  decisionLog,
  onSaveQuickTrade,
  onRemovePaperTrade,
  onClearPaperTrades,
}: RightSidebarProps) {
  const { t } = useLanguage();

  return (
    <aside
      aria-label={t("Thanh AI và Lệnh đã lưu", "AI Copilot and Saved sidebar")}
      aria-hidden={!open}
      className={
        open
          ? "flex h-full w-[360px] shrink-0 flex-col overflow-hidden border-l border-border bg-surface-1"
          : "hidden"
      }
    >
      <Tabs.Root
        value={activeTab}
        onValueChange={(val) => {
          if (val === "chat" || val === "saved") {
            onTabChange(val);
          }
        }}
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        {/* Radix 2-Tab Header Rail */}
        <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border bg-surface-0 px-2.5">
          <Tabs.List
            aria-label={t("Chuyển mục thanh bên phải", "Switch right sidebar tab")}
            className="inline-flex items-center gap-1 rounded-[var(--radius-control)] bg-surface-1 p-0.5"
          >
            <Tabs.Trigger
              value="chat"
              className="inline-flex h-7 items-center gap-1.5 rounded-[var(--radius-control)] px-2.5 text-xs font-medium text-zinc-400 transition hover:text-zinc-100 data-[state=active]:bg-surface-3 data-[state=active]:text-accent"
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              <span>AI</span>
            </Tabs.Trigger>
            <Tabs.Trigger
              value="saved"
              className="inline-flex h-7 items-center gap-1.5 rounded-[var(--radius-control)] px-2.5 text-xs font-medium text-zinc-400 transition hover:text-zinc-100 data-[state=active]:bg-surface-3 data-[state=active]:text-accent"
            >
              <Bookmark className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t("Lưu", "Saved")}</span>
              {decisionLog.length > 0 && (
                <span className="rounded bg-surface-2 px-1.5 font-mono text-[11px] tabular-nums text-zinc-300">
                  {decisionLog.length}
                </span>
              )}
            </Tabs.Trigger>
          </Tabs.List>

          <button
            type="button"
            onClick={onClose}
            title={t("Ẩn thanh bên phải", "Hide right sidebar")}
            aria-label={t("Ẩn thanh bên phải", "Hide right sidebar")}
            className="inline-flex h-7 w-7 items-center justify-center rounded-[var(--radius-control)] text-zinc-400 transition hover:bg-surface-2 hover:text-zinc-100"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Tab 1: AI Copilot (kept mounted via forceMount so chat turns persist across tab switches) */}
        <Tabs.Content
          value="chat"
          forceMount
          className="min-h-0 flex-1 flex-col overflow-hidden data-[state=active]:flex data-[state=inactive]:hidden"
        >
          <RightAiChatPane
            visible={open && activeTab === "chat"}
            graph={graph}
            activePoolAddress={activePoolAddress}
            externalPrompt={externalPrompt}
            prefillPrompt={prefillPrompt}
            onPlanApplied={onPlanApplied}
            onRunSlashCommand={onRunSlashCommand}
            onRunningChange={onRunningChange}
          />
        </Tabs.Content>

        {/* Tab 2: Saved Paper Trades & A2UI Wire Inspector */}
        <Tabs.Content
          value="saved"
          className="min-h-0 flex-1 flex-col overflow-hidden data-[state=active]:flex data-[state=inactive]:hidden"
        >
          <RightSavedPane
            graph={graph}
            pools={pools}
            activePool={activePool}
            decisionLog={decisionLog}
            onSaveQuickTrade={onSaveQuickTrade}
            onRemovePaperTrade={onRemovePaperTrade}
            onClearPaperTrades={onClearPaperTrades}
          />
        </Tabs.Content>
      </Tabs.Root>
    </aside>
  );
}
