"use client";

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import * as Popover from "@radix-ui/react-popover";
import { ArrowUp, Check, Loader2, X } from "lucide-react";
import {
  getQuickCommentSuggestions,
  type PinnedGenUiTarget,
} from "@/lib/genui/element-patch";

export interface GenUiInspectProps {
  inspectMode?: boolean;
  pinnedTarget?: PinnedGenUiTarget | null;
  updatingTargetId?: string | null;
  lastPatchedNotice?: { targetId: string; summary: string } | null;
  onSelectInspectTarget?: (target: PinnedGenUiTarget) => void;
  onDismissPinnedTarget?: () => void;
  onSubmitElementComment?: (target: PinnedGenUiTarget, comment: string) => void;
}

export interface GenUiElementCommentPopoverProps {
  open: boolean;
  target: PinnedGenUiTarget | null;
  isVi: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (target: PinnedGenUiTarget, comment: string) => void;
  children: ReactNode;
}

export function GenUiElementCommentPopover({
  open,
  target,
  isVi,
  onOpenChange,
  onSubmit,
  children,
}: GenUiElementCommentPopoverProps) {
  const textareaId = useId();
  const hintId = useId();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const lastCompositionEndAtRef = useRef<number | null>(null);
  const [comment, setComment] = useState("");

  const suggestions = useMemo(
    () => (target ? getQuickCommentSuggestions(target, isVi) : []),
    [target, isVi]
  );

  const targetId = target?.id ?? null;

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        setComment("");
      }
    });
    return () => {
      cancelled = true;
    };
  }, [open, targetId]);

  const handleSubmit = () => {
    if (!target) return;
    const trimmed = comment.trim();
    if (!trimmed) return;
    setComment("");
    onSubmit(target, trimmed);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      textareaRef.current?.blur();
      onOpenChange(false);
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      // IME-safe Enter submit (Modern Web Guidance: isComposing + keyCode 229 + Safari 50ms window)
      if (
        e.nativeEvent.isComposing ||
        e.nativeEvent.keyCode === 229 ||
        (lastCompositionEndAtRef.current !== null &&
          Math.abs(e.timeStamp - lastCompositionEndAtRef.current) < 50)
      ) {
        return;
      }
      e.preventDefault();
      handleSubmit();
    }
  };

  const stopProp = (e: React.SyntheticEvent) => {
    e.stopPropagation();
  };

  return (
    <Popover.Root open={open && Boolean(target)} onOpenChange={onOpenChange}>
      <Popover.Anchor asChild>{children}</Popover.Anchor>

      {target && (
        <Popover.Portal>
          <Popover.Content
            side="bottom"
            align="start"
            sideOffset={8}
            collisionPadding={12}
            data-testid="genui-inspect-popover"
            data-genui-inspect-popover="true"
            onClick={stopProp}
            onPointerDown={stopProp}
            onOpenAutoFocus={(e) => {
              e.preventDefault();
              textareaRef.current?.focus();
            }}
            onEscapeKeyDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
              textareaRef.current?.blur();
              onOpenChange(false);
            }}
            className="nodrag nopan z-[130] w-[348px] max-w-[92vw] rounded-[var(--radius-panel)] border border-zinc-700/80 bg-surface-2 p-3 text-xs text-zinc-100 shadow-2xl focus:outline-none"
          >
            {/* Header: indicator dot + shortTypeLabel chip + truncated label + mono value + close */}
            <div className="flex items-center justify-between gap-2 border-b border-border pb-2">
              <div className="flex min-w-0 flex-1 items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="h-2 w-2 shrink-0 rounded-full bg-sky-400"
                />
                <span className="shrink-0 rounded-[3px] border border-sky-400/40 bg-sky-500/12 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
                  {target.shortTypeLabel}
                </span>
                <span
                  title={target.label}
                  className="min-w-0 flex-1 truncate font-semibold text-zinc-100"
                >
                  {target.label}
                </span>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                {target.currentValueText && (
                  <span
                    title={target.currentValueText}
                    className="max-w-[92px] truncate rounded-[3px] border border-border bg-surface-1 px-1.5 py-0.5 font-mono text-[10.5px] tabular-nums text-zinc-300"
                  >
                    {target.currentValueText}
                  </span>
                )}
                <button
                  type="button"
                  data-testid="genui-inspect-popover-close"
                  onClick={() => onOpenChange(false)}
                  aria-label={isVi ? "Đóng hộp góp ý" : "Close comment popover"}
                  className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-control)] text-zinc-400 transition-colors hover:bg-surface-3 hover:text-zinc-100"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>

            {/* Quick suggestion chips */}
            {suggestions.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {suggestions.map((suggestion, idx) => (
                  <button
                    key={suggestion}
                    type="button"
                    data-testid={`genui-inspect-suggestion-${idx}`}
                    onClick={() => {
                      setComment(suggestion);
                      requestAnimationFrame(() => {
                        const el = textareaRef.current;
                        if (el) {
                          el.focus();
                          const len = suggestion.length;
                          el.setSelectionRange(len, len);
                        }
                      });
                    }}
                    className="cursor-pointer rounded-[3px] border border-border bg-surface-1 px-2 py-1 text-left text-[11px] leading-tight text-zinc-300 transition-colors hover:border-sky-400/50 hover:bg-surface-3 hover:text-zinc-50"
                  >
                    {suggestion}
                  </button>
                ))}
              </div>
            )}

            {/* Comment form */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleSubmit();
              }}
              className="mt-2.5"
            >
              <label htmlFor={textareaId} className="sr-only">
                {isVi
                  ? `Nhập yêu cầu chỉnh sửa cho ${target.label}`
                  : `Enter edit comment for ${target.label}`}
              </label>
              <textarea
                ref={textareaRef}
                id={textareaId}
                name="elementComment"
                data-testid="genui-inspect-comment-input"
                rows={2}
                value={comment}
                aria-describedby={hintId}
                enterKeyHint="send"
                onChange={(e) => setComment(e.target.value)}
                onCompositionEnd={(e) => {
                  lastCompositionEndAtRef.current = e.timeStamp;
                }}
                onKeyDown={handleKeyDown}
                placeholder={
                  isVi
                    ? "VD: Thêm dòng -40% và +80%, thêm cột VND, đổi tên..."
                    : "e.g. Add -40% & +80% rows, add column, rename..."
                }
                className="w-full resize-none rounded-[var(--radius-control)] border border-border bg-surface-0 px-2.5 py-2 text-xs leading-relaxed text-zinc-100 placeholder:text-zinc-500 transition-colors focus:border-sky-400/70 focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-sky-400/85"
              />

              <div className="mt-2 flex items-center justify-between gap-2">
                <span id={hintId} className="text-[10.5px] text-zinc-400">
                  {isVi
                    ? "Tức thì 0ms hoặc qua AI AST"
                    : "Instant 0ms or AI AST"}
                </span>

                <button
                  type="submit"
                  data-testid="genui-inspect-comment-submit"
                  disabled={!comment.trim()}
                  className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-[var(--radius-control)] bg-[var(--btn-primary-bg)] px-2.5 text-[11.5px] font-semibold text-[var(--btn-primary-fg)] transition-colors hover:bg-[var(--btn-primary-hover)] disabled:cursor-not-allowed disabled:bg-surface-3 disabled:text-zinc-500"
                >
                  <span>{isVi ? "Áp dụng" : "Apply"}</span>
                  <ArrowUp className="h-3 w-3 shrink-0" aria-hidden="true" />
                </button>
              </div>
            </form>
          </Popover.Content>
        </Popover.Portal>
      )}
    </Popover.Root>
  );
}

export interface InspectableGenUiBlockProps {
  target: PinnedGenUiTarget;
  inspect?: GenUiInspectProps;
  isVi: boolean;
  className?: string;
  children: ReactNode;
}

export function InspectableGenUiBlock({
  target,
  inspect,
  isVi,
  className = "",
  children,
}: InspectableGenUiBlockProps) {
  const inspectMode = Boolean(inspect?.inspectMode);
  const isPinned = Boolean(
    inspect?.pinnedTarget && inspect.pinnedTarget.id === target.id
  );
  const isUpdating = Boolean(
    inspect?.updatingTargetId && inspect.updatingTargetId === target.id
  );
  const isJustPatched = Boolean(
    inspect?.lastPatchedNotice &&
      inspect.lastPatchedNotice.targetId === target.id
  );

  // Zero-overhead passthrough in normal mode
  if (!inspectMode && !isPinned && !isUpdating && !isJustPatched) {
    return <>{children}</>;
  }

  const handleClickCapture = (e: MouseEvent<HTMLDivElement>) => {
    if (!inspectMode) return;
    const el = e.target as HTMLElement | null;
    if (el?.closest("[data-genui-inspect-popover]")) return;
    e.preventDefault();
    e.stopPropagation();
    inspect?.onSelectInspectTarget?.(target);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!inspectMode) return;
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      inspect?.onSelectInspectTarget?.(target);
    } else if (e.key === " ") {
      e.preventDefault();
    }
  };

  const handleKeyUp = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!inspectMode) return;
    if (e.key === " ") {
      e.preventDefault();
      e.stopPropagation();
      inspect?.onSelectInspectTarget?.(target);
    }
  };

  const stateClasses = isUpdating
    ? "relative"
    : isPinned
      ? `relative cursor-crosshair${inspectMode ? " pointer-events-auto [&>*:not([data-inspect-chrome])]:pointer-events-none" : ""}`
      : inspectMode
        ? "relative cursor-crosshair pointer-events-auto focus-visible:outline-none [&>*:not([data-inspect-chrome])]:pointer-events-none"
        : "relative";

  const wrappedBlock = (
    <div
      data-inspect-target-id={target.id}
      data-inspect-kind={target.kind}
      data-inspect-mode={inspectMode ? "true" : undefined}
      data-inspect-pinned={isPinned ? "true" : undefined}
      data-inspect-updating={isUpdating ? "true" : undefined}
      role={inspectMode ? "button" : undefined}
      tabIndex={inspectMode ? 0 : undefined}
      aria-label={
        inspectMode
          ? isVi
            ? `Chọn để chỉnh sửa ${target.shortTypeLabel}: ${target.label}`
            : `Select to edit ${target.shortTypeLabel}: ${target.label}`
          : undefined
      }
      aria-expanded={inspectMode ? isPinned : undefined}
      onClickCapture={handleClickCapture}
      onKeyDown={handleKeyDown}
      onKeyUp={handleKeyUp}
      className={`${stateClasses} ${className}`.trim()}
    >
      {children}

      {/* Top-layer DevTools-grade Rectangular Bounding Frame (paints above opaque cards/tables/charts) */}
      {(inspectMode || isPinned) && !isUpdating && (
        <div
          data-inspect-chrome="true"
          data-inspect-frame="true"
          aria-hidden="true"
          className="pointer-events-none absolute -inset-[1px] z-20 rounded-[6px] border-2 border-sky-400 bg-sky-400/[0.08] shadow-[0_0_0_1px_rgba(56,189,248,0.25)] opacity-0 transition-opacity duration-75"
        >
          <span className="absolute right-1.5 top-1.5 inline-flex max-w-[160px] items-center truncate rounded-[3px] bg-sky-400 px-1.5 py-0.5 text-[10px] leading-none font-semibold text-[#131417] shadow-sm">
            {target.shortTypeLabel}
          </span>
        </div>
      )}

      {/* Top-layer AI AST Updating Pulse Frame + Pill */}
      {isUpdating && (
        <>
          <div
            data-inspect-chrome="true"
            aria-hidden="true"
            className="pointer-events-none absolute -inset-[1px] z-20 rounded-[6px] border border-sky-400/75 daneon-inspect-updating"
          />
          <span
            data-inspect-chrome="true"
            data-testid="genui-inspect-updating-pill"
            role="status"
            className="pointer-events-none absolute right-1.5 top-1.5 z-20 inline-flex items-center gap-1.5 rounded-[3px] border border-sky-400/55 bg-surface-0/95 px-2 py-0.5 text-[10.5px] font-medium text-sky-300 shadow-sm"
          >
            <Loader2 className="h-3 w-3 shrink-0 animate-spin" aria-hidden="true" />
            <span>{isVi ? "Đang cập nhật..." : "Updating..."}</span>
          </span>
        </>
      )}

      {/* Top-layer Instant Patch Confirmation Frame + Pill */}
      {isJustPatched && !isUpdating && inspect?.lastPatchedNotice && (
        <>
          {!inspectMode && !isPinned && (
            <div
              data-inspect-chrome="true"
              aria-hidden="true"
              className="pointer-events-none absolute -inset-[1px] z-20 rounded-[6px] border border-up/50 bg-up/[0.04]"
            />
          )}
          {target.kind === "input" ? (
            <div
              data-inspect-chrome="true"
              data-testid="genui-inspect-patched-pill"
              role="status"
              className="pointer-events-none mx-3 mt-1 mb-1.5 flex items-center gap-1 rounded-[3px] border border-up/45 bg-up/10 px-2 py-0.5 text-[10.5px] font-medium text-up"
            >
              <Check className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span className="truncate">{inspect.lastPatchedNotice.summary}</span>
            </div>
          ) : (
            <span
              data-inspect-chrome="true"
              data-testid="genui-inspect-patched-pill"
              role="status"
              className="pointer-events-none absolute right-1.5 top-1.5 z-20 inline-flex max-w-[260px] items-center gap-1 rounded-[3px] border border-up/50 bg-surface-0/95 px-2 py-0.5 text-[10.5px] font-medium text-up shadow-sm"
            >
              <Check className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span className="truncate">{inspect.lastPatchedNotice.summary}</span>
            </span>
          )}
        </>
      )}
    </div>
  );

  if (isPinned) {
    return (
      <GenUiElementCommentPopover
        open={true}
        target={inspect?.pinnedTarget ?? target}
        isVi={isVi}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            inspect?.onDismissPinnedTarget?.();
          }
        }}
        onSubmit={(submittedTarget, comment) => {
          inspect?.onSubmitElementComment?.(submittedTarget, comment);
        }}
      >
        {wrappedBlock}
      </GenUiElementCommentPopover>
    );
  }

  return wrappedBlock;
}
