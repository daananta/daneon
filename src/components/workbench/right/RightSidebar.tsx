"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { MessageSquare, Plus, X } from "lucide-react";
import type { SolanaPool } from "@/lib/types";
import type { WhiteboardGraphState } from "@/whiteboard/types";
import type { ParsedSlashCommand } from "@/lib/commands";
import type { PinnedElementContext } from "@/lib/genui/types";
import { useLanguage } from "@/lib/i18n";
import {
  RightAiChatPane,
  type WhiteboardPlanResponse,
} from "./RightAiChatPane";

export type { WhiteboardPlanResponse };

const AI_SIDEBAR_WIDTH_STORAGE_KEY = "daneon_ai_sidebar_width_v1";
const AI_SIDEBAR_MIN_WIDTH = 280;
const AI_SIDEBAR_MAX_WIDTH = 640;

function clampSidebarWidth(rawWidth: number, viewportWidth?: number): number {
  const vw =
    viewportWidth ?? (typeof window !== "undefined" ? window.innerWidth : 1280);
  const isDesktop = vw >= 1024;
  const viewportMax = isDesktop
    ? Math.max(AI_SIDEBAR_MIN_WIDTH, Math.min(AI_SIDEBAR_MAX_WIDTH, Math.floor(vw * 0.48)))
    : Math.min(360, Math.floor(vw * 0.92));
  const floor = isDesktop ? AI_SIDEBAR_MIN_WIDTH : Math.min(AI_SIDEBAR_MIN_WIDTH, viewportMax);
  return Math.round(Math.max(floor, Math.min(viewportMax, rawWidth)));
}

export interface RightSidebarProps {
  onExplorePool: (pool: SolanaPool) => void;
  open: boolean;
  onClose: () => void;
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
  onPlanApplied: (
    result: WhiteboardPlanResponse,
    prompt: string,
    refreshTarget?: import("@/lib/genui/types").RefreshPlanTarget | null
  ) => void;
  onRunSlashCommand?: (cmd: ParsedSlashCommand) => string | boolean | void;
  onRunningChange?: (running: boolean) => void;
}

export function RightSidebar({
  onExplorePool,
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
  const [preferredWidth, setPreferredWidth] = useState<number | null>(null);
  const [viewportWidth, setViewportWidth] = useState<number | null>(null);
  const [isResizing, setIsResizing] = useState(false);
  const asideRef = useRef<HTMLElement | null>(null);
  const dragStateRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const latestPreferredRef = useRef<number | null>(null);

  const isDesktopViewport = viewportWidth !== null && viewportWidth >= 1024;
  const renderedWidth =
    isDesktopViewport && preferredWidth !== null
      ? clampSidebarWidth(preferredWidth, viewportWidth)
      : null;

  const persistWidth = useCallback((nextWidth: number | null) => {
    const normalized =
      nextWidth === null
        ? null
        : Math.round(Math.max(AI_SIDEBAR_MIN_WIDTH, Math.min(AI_SIDEBAR_MAX_WIDTH, nextWidth)));
    latestPreferredRef.current = normalized;
    setPreferredWidth(normalized);
    try {
      if (normalized === null) {
        window.localStorage.removeItem(AI_SIDEBAR_WIDTH_STORAGE_KEY);
      } else {
        window.localStorage.setItem(AI_SIDEBAR_WIDTH_STORAGE_KEY, String(normalized));
      }
    } catch {
      // Ignore storage quota/privacy mode failures
    }
  }, []);

  // Hydrate saved desktop width on mount; viewport resizes only update viewportWidth without mutating preferredWidth.
  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled) return;
      setViewportWidth(window.innerWidth);
      try {
        const saved = window.localStorage.getItem(AI_SIDEBAR_WIDTH_STORAGE_KEY);
        if (saved) {
          const parsed = Number(saved);
          if (Number.isFinite(parsed) && parsed >= AI_SIDEBAR_MIN_WIDTH) {
            const bounded = Math.round(
              Math.max(AI_SIDEBAR_MIN_WIDTH, Math.min(AI_SIDEBAR_MAX_WIDTH, parsed))
            );
            latestPreferredRef.current = bounded;
            setPreferredWidth(bounded);
          }
        }
      } catch {
        // Ignore storage read errors
      }
    });

    const handleWindowResize = () => {
      setViewportWidth(window.innerWidth);
    };
    window.addEventListener("resize", handleWindowResize);
    return () => {
      cancelled = true;
      window.removeEventListener("resize", handleWindowResize);
    };
  }, []);

  // Pointer drag resize loop
  useEffect(() => {
    if (!isResizing) return;

    const prevUserSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";

    const handlePointerMove = (e: PointerEvent) => {
      const drag = dragStateRef.current;
      if (!drag) return;
      // Left edge handle: dragging left (smaller clientX) widens the right sidebar
      const deltaX = drag.startX - e.clientX;
      const next = clampSidebarWidth(drag.startWidth + deltaX, window.innerWidth);
      latestPreferredRef.current = next;
      setPreferredWidth(next);
    };

    const finishResize = () => {
      dragStateRef.current = null;
      setIsResizing(false);
      if (latestPreferredRef.current !== null) {
        try {
          window.localStorage.setItem(
            AI_SIDEBAR_WIDTH_STORAGE_KEY,
            String(latestPreferredRef.current)
          );
        } catch {
          // Ignore storage write errors
        }
      }
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", finishResize);
    window.addEventListener("pointercancel", finishResize);
    return () => {
      document.body.style.userSelect = prevUserSelect;
      document.body.style.cursor = prevCursor;
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", finishResize);
      window.removeEventListener("pointercancel", finishResize);
    };
  }, [isResizing]);

  const handleResizePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const currentWidth =
        renderedWidth ??
        asideRef.current?.getBoundingClientRect().width ??
        400;
      dragStateRef.current = {
        startX: e.clientX,
        startWidth: currentWidth,
      };
      setIsResizing(true);
    },
    [renderedWidth]
  );

  const handleResizeKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      const currentWidth =
        renderedWidth ??
        asideRef.current?.getBoundingClientRect().width ??
        400;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        persistWidth(clampSidebarWidth(currentWidth + 24, window.innerWidth));
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        persistWidth(clampSidebarWidth(currentWidth - 24, window.innerWidth));
      } else if (e.key === "Home") {
        e.preventDefault();
        persistWidth(null);
      }
    },
    [persistWidth, renderedWidth]
  );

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

  const drawerStyle =
    renderedWidth !== null
      ? ({ "--ai-drawer-w": `${renderedWidth}px` } as React.CSSProperties)
      : undefined;

  return (
    <aside
      ref={asideRef}
      id="daneon-ai-sidebar"
      data-testid="right-ai-sidebar"
      data-state={open ? "open" : "closed"}
      data-resizing={isResizing ? "true" : "false"}
      aria-label={t("Trợ lý", "Assistant")}
      aria-hidden={!open}
      inert={!open}
      style={drawerStyle}
      className="daneon-ai-drawer shrink-0"
    >
      {/* Left-edge desktop resize handle */}
      {open && (
        <div
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label={t("Chỉnh độ rộng khung Trợ lý", "Resize Assistant panel")}
          aria-valuemin={AI_SIDEBAR_MIN_WIDTH}
          aria-valuemax={AI_SIDEBAR_MAX_WIDTH}
          aria-valuenow={renderedWidth ?? 400}
          data-testid="ai-sidebar-resize-handle"
          title={t(
            "Kéo để chỉnh độ rộng · Nhấp đúp để đặt lại mặc định",
            "Drag to resize · Double-click to reset width"
          )}
          onPointerDown={handleResizePointerDown}
          onDoubleClick={() => persistWidth(null)}
          onKeyDown={handleResizeKeyDown}
          className="group absolute inset-y-0 left-0 z-30 hidden w-2 cursor-col-resize items-center justify-start focus:outline-none lg:flex"
        >
          <span
            aria-hidden="true"
            className={`h-full w-[2px] transition-colors ${
              isResizing
                ? "bg-sky-400/80"
                : "bg-transparent group-hover:bg-sky-400/45 group-focus-visible:bg-sky-400/75"
            }`}
          />
        </div>
      )}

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
        onExplorePool={onExplorePool}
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
