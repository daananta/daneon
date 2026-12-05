"use client";

import { useEffect, useRef, useState } from "react";
import {
  Activity,
  Check,
  ChevronDown,
  Layers,
  LayoutGrid,
  Radar,
  Save,
  Trash2,
} from "lucide-react";
import type { SavedWorkspace } from "@/lib/commands";
import { useLanguage } from "@/lib/i18n";

export type BuiltInWorkspacePreset = "sol-terminal" | "ai-meme-3" | "sol-whale";

export interface WorkspacePopoverProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  activeWorkspaceName: string;
  savedWorkspaces: SavedWorkspace[];
  justSaved: boolean;
  onSaveWorkspace: (name: string) => void;
  onLoadWorkspace: (ws: SavedWorkspace) => void;
  onDeleteWorkspace: (id: string) => void;
  onRunPresetLayout: (preset: BuiltInWorkspacePreset) => void;
}

export function WorkspacePopover({
  open,
  onOpenChange,
  activeWorkspaceName,
  savedWorkspaces,
  justSaved,
  onSaveWorkspace,
  onLoadWorkspace,
  onDeleteWorkspace,
  onRunPresetLayout,
}: WorkspacePopoverProps) {
  const { t } = useLanguage();
  const [nameInput, setNameInput] = useState("");
  const containerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;

    const raf = requestAnimationFrame(() => {
      inputRef.current?.focus();
    });

    const handlePointerDown = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as globalThis.Node)
      ) {
        onOpenChange(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onOpenChange(false);
      }
    };

    document.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, onOpenChange]);

  const handleSaveSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const targetName =
      nameInput.trim() ||
      (activeWorkspaceName && activeWorkspaceName !== "Mặc định" && activeWorkspaceName !== "Default"
        ? activeWorkspaceName
        : `Workspace ${savedWorkspaces.length + 1}`);
    onSaveWorkspace(targetName);
    setNameInput("");
    onOpenChange(false);
  };

  const builtInPresets: Array<{
    key: BuiltInWorkspacePreset;
    label: string;
    cmd: string;
    Icon: typeof Activity;
    accentClass: string;
  }> = [
    {
      key: "sol-terminal",
      label: "SOL Terminal",
      cmd: "/reset",
      Icon: Activity,
      accentClass: "text-sky-400",
    },
    {
      key: "ai-meme-3",
      label: t("3 Memecoin AI", "Top 3 AI Memes"),
      cmd: "/ai-meme",
      Icon: LayoutGrid,
      accentClass: "text-violet-400",
    },
    {
      key: "sol-whale",
      label: t("Cá voi & Nến SOL", "SOL Whales & Spikes"),
      cmd: "/whale SOL",
      Icon: Radar,
      accentClass: "text-emerald-400",
    },
  ];

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => onOpenChange(!open)}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={t("Không gian làm việc (⌘S)", "Workspaces (⌘S)")}
        className={`inline-flex h-7 items-center gap-1.5 rounded-lg border px-2 text-[11px] font-medium transition ${
          justSaved
            ? "border-emerald-400/40 bg-emerald-400/10 text-emerald-200"
            : open
              ? "border-sky-400/40 bg-[#181c28] text-white"
              : "border-white/[0.08] bg-white/[0.03] text-zinc-300 hover:border-white/[0.14] hover:bg-white/[0.06] hover:text-zinc-100"
        }`}
      >
        {justSaved ? (
          <Check className="h-3 w-3 shrink-0 text-emerald-400" />
        ) : (
          <Layers className="h-3 w-3 shrink-0 text-zinc-400" />
        )}
        <span className="max-w-[100px] truncate">{activeWorkspaceName}</span>
        <ChevronDown
          className={`h-3 w-3 text-zinc-500 transition-transform ${
            open ? "rotate-180 text-sky-300" : ""
          }`}
        />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label={t("Quản lý Workspace", "Workspace Manager")}
          className="absolute left-0 top-[calc(100%+6px)] z-50 w-[296px] overflow-hidden rounded-xl border border-white/[0.1] bg-[#0e1016]/98 p-2.5 shadow-2xl backdrop-blur-xl"
        >
          {/* Quick Save Row (⌘S) */}
          <form onSubmit={handleSaveSubmit} className="flex items-center gap-1.5">
            <input
              ref={inputRef}
              type="text"
              value={nameInput}
              onChange={(e) => setNameInput(e.target.value)}
              placeholder={t("Tên workspace...", "Workspace name...")}
              aria-label={t("Tên workspace", "Workspace name")}
              className="min-w-0 flex-1 rounded-lg border border-white/[0.08] bg-[#141720] px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-sky-400/45 focus:outline-none"
            />
            <button
              type="submit"
              title={t("Lưu workspace hiện tại (⌘S)", "Save current workspace (⌘S)")}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg bg-sky-400 px-2.5 text-[11px] font-semibold text-zinc-950 transition hover:bg-sky-300"
            >
              <Save className="h-3 w-3" />
              <span>{t("Lưu", "Save")}</span>
            </button>
          </form>

          {/* Built-in 1-click Pro Layouts */}
          <div className="mt-2.5 border-t border-white/[0.06] pt-2">
            <div className="mb-1 px-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
              {t("Bố cục nhanh", "Pro Layouts")}
            </div>
            <div className="space-y-0.5">
              {builtInPresets.map(({ key, label, cmd, Icon, accentClass }) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    onRunPresetLayout(key);
                    onOpenChange(false);
                  }}
                  className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-xs text-zinc-200 transition hover:bg-white/[0.06] hover:text-white"
                >
                  <span className="inline-flex items-center gap-2">
                    <Icon className={`h-3.5 w-3.5 shrink-0 ${accentClass}`} />
                    <span className="font-medium">{label}</span>
                  </span>
                  <span className="font-mono text-[10px] text-zinc-500">{cmd}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Saved Workspaces List */}
          {savedWorkspaces.length > 0 && (
            <div className="mt-2.5 border-t border-white/[0.06] pt-2">
              <div className="mb-1 flex items-center justify-between px-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                <span>{t("Đã lưu", "Saved")}</span>
                <span className="font-mono text-zinc-600">{savedWorkspaces.length}</span>
              </div>
              <div className="daneon-scroll max-h-44 space-y-0.5 overflow-y-auto">
                {savedWorkspaces.map((ws) => {
                  const isCurrent = ws.name === activeWorkspaceName;
                  return (
                    <div
                      key={ws.id}
                      className={`group flex items-center justify-between gap-1 rounded-lg px-2 py-1.5 transition ${
                        isCurrent
                          ? "bg-sky-400/10 text-sky-200"
                          : "text-zinc-300 hover:bg-white/[0.05] hover:text-white"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onLoadWorkspace(ws);
                          onOpenChange(false);
                        }}
                        className="flex min-w-0 flex-1 items-center gap-2 text-left text-xs"
                      >
                        <span className="truncate font-medium">{ws.name}</span>
                        <span className="shrink-0 rounded bg-white/[0.06] px-1 font-mono text-[9.5px] tabular-nums text-zinc-400">
                          {ws.nodeCount}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteWorkspace(ws.id)}
                        title={t("Xóa workspace", "Delete workspace")}
                        aria-label={t("Xóa workspace", "Delete workspace")}
                        className="rounded p-1 text-zinc-600 opacity-0 transition hover:bg-white/[0.06] hover:text-rose-400 group-hover:opacity-100"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
