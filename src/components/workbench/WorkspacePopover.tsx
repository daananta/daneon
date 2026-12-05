"use client";

import { useEffect, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import {
  Activity,
  Check,
  ChevronDown,
  Download,
  Layers,
  LayoutGrid,
  Radar,
  Save,
  ShieldCheck,
  Sparkles,
  Trash2,
} from "lucide-react";
import type { SavedWorkspaceRecord } from "@/store/workbenchStore";
import { useLanguage } from "@/lib/i18n";

export type BuiltInWorkspacePreset =
  | "default-terminal"
  | "genui-borrow"
  | "rwa-audit"
  | "multi-compare"
  | "ai-meme-3"
  | "sol-whale";

export interface WorkspacePopoverProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  activeWorkspaceName: string;
  savedWorkspaces: SavedWorkspaceRecord[];
  justSaved: boolean;
  onSaveWorkspace: (name: string) => void;
  onLoadWorkspace: (ws: SavedWorkspaceRecord) => void;
  onDeleteWorkspace: (idOrName: string) => void;
  onRunPresetLayout: (preset: BuiltInWorkspacePreset) => void;
  onExportSnapshot?: () => void;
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
  onExportSnapshot,
}: WorkspacePopoverProps) {
  const { t, tk } = useLanguage();
  const [nameInput, setNameInput] = useState("");
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // Capture-phase outside pointerdown guard + autofocus quick-save input
  useEffect(() => {
    if (!open) return;

    const raf = requestAnimationFrame(() => {
      inputRef.current?.focus();
    });

    const handleCapturePointerDown = (e: PointerEvent) => {
      const target = e.target;
      if (!(target instanceof Node)) return;
      if (triggerRef.current?.contains(target)) return;
      if (contentRef.current?.contains(target)) return;
      onOpenChange(false);
    };

    document.addEventListener("pointerdown", handleCapturePointerDown, true);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("pointerdown", handleCapturePointerDown, true);
    };
  }, [open, onOpenChange]);

  const handleSaveSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const targetName =
      nameInput.trim() ||
      (activeWorkspaceName &&
      activeWorkspaceName !== "Mặc định" &&
      activeWorkspaceName !== "Default"
        ? activeWorkspaceName
        : `Workspace ${savedWorkspaces.length + 1}`);
    onSaveWorkspace(targetName);
    setNameInput("");
    onOpenChange(false);
  };

  const builtInPresets: Array<{
    key: BuiltInWorkspacePreset;
    label: string;
    meta: string;
    Icon: typeof Activity;
  }> = [
    {
      key: "default-terminal",
      label: t("Terminal SOL Mặc định", "Default Terminal"),
      meta: "/reset",
      Icon: Activity,
    },
    {
      key: "genui-borrow",
      label: t("Kamino Vay + LP (GenUI)", "Kamino Borrow + LP"),
      meta: "AI App",
      Icon: Sparkles,
    },
    {
      key: "rwa-audit",
      label: t("Kiểm toán RWA (NVDAx + PAXG)", "RWA Audit (NVDAx + PAXG)"),
      meta: "RWA",
      Icon: ShieldCheck,
    },
    {
      key: "multi-compare",
      label: t("So sánh SOL · WETH · JUP", "Compare SOL · WETH · JUP"),
      meta: "/compare",
      Icon: LayoutGrid,
    },
    {
      key: "ai-meme-3",
      label: t("Top 3 Memecoin AI", "Top 3 AI Memes"),
      meta: "/ai-meme",
      Icon: LayoutGrid,
    },
    {
      key: "sol-whale",
      label: t("Cá voi & Nến đột biến SOL", "SOL Whales & Spikes"),
      meta: "/whale",
      Icon: Radar,
    },
  ];

  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger asChild>
        <button
          ref={triggerRef}
          type="button"
          aria-expanded={open}
          aria-haspopup="dialog"
          title={t("Bố cục & Không gian làm việc (⌘S)", "Layouts & Workspaces (⌘S)")}
          className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[var(--radius-control)] border px-2.5 text-xs font-medium transition ${
            justSaved
              ? "border-border-focus bg-accent/15 text-accent"
              : open
                ? "border-border-focus bg-surface-3 text-white"
                : "border-border bg-surface-2 text-zinc-200 hover:border-border-focus hover:bg-surface-3 hover:text-white"
          }`}
        >
          {justSaved ? (
            <Check className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
          ) : (
            <Layers className="h-3.5 w-3.5 shrink-0 text-zinc-400" aria-hidden="true" />
          )}
          <span className="max-w-[116px] truncate">{activeWorkspaceName}</span>
          <ChevronDown
            className={`h-3.5 w-3.5 text-zinc-400 transition-transform ${
              open ? "rotate-180 text-accent" : ""
            }`}
            aria-hidden="true"
          />
        </button>
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Content
          ref={contentRef}
          side="bottom"
          align="start"
          sideOffset={6}
          collisionPadding={12}
          onEscapeKeyDown={() => {
            onOpenChange(false);
            triggerRef.current?.focus();
          }}
          className="z-[110] w-[320px] overflow-hidden rounded-[var(--radius-panel)] border border-border bg-surface-2 p-3 shadow-2xl outline-none"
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
              className="min-w-0 flex-1 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-border-focus focus:outline-none"
            />
            <button
              type="submit"
              title={t("Lưu workspace hiện tại (⌘S)", "Save current workspace (⌘S)")}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[var(--radius-control)] bg-accent px-2.5 text-xs font-semibold text-zinc-950 transition hover:bg-sky-300"
            >
              <Save className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t("Lưu", "Save")}</span>
            </button>
          </form>

          {/* Merged Built-In Layouts */}
          <div className="mt-3 border-t border-border pt-2.5">
            <div className="mb-1.5 px-1 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
              {tk("builtinLayouts")}
            </div>
            <div className="space-y-0.5">
              {builtInPresets.map(({ key, label, meta, Icon }) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    onRunPresetLayout(key);
                    onOpenChange(false);
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded-[var(--radius-control)] px-2 py-1.5 text-left text-xs text-zinc-200 transition hover:bg-surface-3 hover:text-white"
                >
                  <span className="inline-flex min-w-0 items-center gap-2">
                    <Icon className="h-3.5 w-3.5 shrink-0 text-zinc-400" aria-hidden="true" />
                    <span className="truncate font-medium">{label}</span>
                  </span>
                  <span className="shrink-0 font-mono text-[11px] text-zinc-400">
                    {meta}
                  </span>
                </button>
              ))}
            </div>
          </div>

          {/* Saved Workspaces List */}
          {savedWorkspaces.length > 0 && (
            <div className="mt-3 border-t border-border pt-2.5">
              <div className="mb-1.5 flex items-center justify-between px-1 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                <span>{t("Đã lưu", "Saved")}</span>
                <span className="font-mono tabular-nums text-zinc-400">
                  {savedWorkspaces.length}
                </span>
              </div>
              <div className="daneon-scroll max-h-44 space-y-0.5 overflow-y-auto">
                {savedWorkspaces.map((ws) => {
                  const wsKey = ws.id ?? ws.name;
                  const isCurrent = ws.name === activeWorkspaceName;
                  return (
                    <div
                      key={wsKey}
                      className={`group flex items-center justify-between gap-1 rounded-[var(--radius-control)] px-2 py-1.5 transition ${
                        isCurrent
                          ? "bg-accent/15 text-accent"
                          : "text-zinc-200 hover:bg-surface-3 hover:text-white"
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
                        <span className="shrink-0 rounded bg-surface-1 px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-zinc-400">
                          {ws.graph.nodes.length}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteWorkspace(wsKey)}
                        title={t("Xóa workspace", "Delete workspace")}
                        aria-label={t("Xóa workspace", "Delete workspace")}
                        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-zinc-400 opacity-0 transition hover:bg-surface-1 hover:text-down group-hover:opacity-100 focus-visible:opacity-100"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Footer: Shortcut hint + Export JSON */}
          <div className="mt-3 flex items-center justify-between border-t border-border pt-2 text-[11px] text-zinc-400">
            <span>
              <kbd className="rounded border border-border bg-surface-1 px-1 py-0.5 font-mono text-[11px] text-zinc-300">
                ⌘S
              </kbd>{" "}
              {t("Lưu nhanh", "Quick save")}
            </span>
            {onExportSnapshot && (
              <button
                type="button"
                onClick={() => {
                  onExportSnapshot();
                  onOpenChange(false);
                }}
                className="inline-flex items-center gap-1 rounded-[var(--radius-control)] px-2 py-1 text-[11px] font-medium text-zinc-300 transition hover:bg-surface-3 hover:text-white"
              >
                <Download className="h-3 w-3" aria-hidden="true" />
                <span>{t("Xuất JSON", "Export JSON")}</span>
              </button>
            )}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
