"use client";

import React, { useEffect, useState } from "react";
import { AlertTriangle, Clock, Inbox, Loader2, RefreshCw } from "lucide-react";
import { useLanguage } from "@/lib/i18n";

export type PanelStateStatus = "loading" | "empty" | "error" | "stale";

export interface PanelStateProps {
  status: PanelStateStatus;
  title?: string;
  description?: string;
  onRetry?: () => void;
  updatedAt?: number | null;
  compact?: boolean;
  className?: string;
}

function useRelativeSeconds(updatedAt?: number | null): number | null {
  const [nowMs, setNowMs] = useState<number | null>(null);

  useEffect(() => {
    if (updatedAt == null || !Number.isFinite(updatedAt)) return;
    let active = true;
    queueMicrotask(() => {
      if (active) setNowMs(Date.now());
    });
    const timer = window.setInterval(() => {
      if (active) setNowMs(Date.now());
    }, 1_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [updatedAt]);

  if (nowMs === null || updatedAt == null || !Number.isFinite(updatedAt)) return null;
  return Math.max(0, Math.floor((nowMs - updatedAt) / 1_000));
}

export function PanelState({
  status,
  title,
  description,
  onRetry,
  updatedAt,
  compact = false,
  className = "",
}: PanelStateProps): React.JSX.Element {
  const { tk } = useLanguage();
  const secondsAgo = useRelativeSeconds(updatedAt);

  const defaultTitle =
    status === "loading"
      ? tk("loadingData")
      : status === "error"
        ? tk("apiError")
        : status === "stale"
          ? tk("dataStale")
          : tk("noData");

  const resolvedTitle = title?.trim() || defaultTitle;
  const ageText = secondsAgo !== null ? tk("updatedSecondsAgo", { s: secondsAgo }) : null;

  const renderIcon = () => {
    const iconCls = compact ? "h-3.5 w-3.5 shrink-0" : "h-4 w-4 shrink-0";
    if (status === "loading") {
      return <Loader2 className={`${iconCls} animate-spin text-[var(--accent)]`} aria-hidden="true" />;
    }
    if (status === "error") {
      return <AlertTriangle className={`${iconCls} text-[var(--down)]`} aria-hidden="true" />;
    }
    if (status === "stale") {
      return <Clock className={`${iconCls} text-amber-400`} aria-hidden="true" />;
    }
    return <Inbox className={`${iconCls} text-zinc-400`} aria-hidden="true" />;
  };

  if (compact) {
    const toneClass =
      status === "error"
        ? "border-red-500/25 bg-red-500/[0.06] text-red-200"
        : status === "stale"
          ? "border-amber-400/25 bg-amber-400/[0.06] text-amber-200"
          : "border-[var(--border)] bg-[var(--surface-2)] text-zinc-300";

    return (
      <div
        role={status === "error" ? "alert" : "status"}
        className={`flex items-center justify-between gap-2 rounded-[var(--radius-control)] border px-2.5 py-1.5 text-[11px] leading-snug ${toneClass} ${className}`.trim()}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          {renderIcon()}
          <span className="shrink-0 whitespace-nowrap font-medium">
            {resolvedTitle}
          </span>
          {description && (
            <span className="hidden truncate text-zinc-400 sm:inline">
              · {description}
            </span>
          )}
          {ageText && (
            <span className="shrink-0 font-mono text-[11px] text-zinc-400 tabular-nums">
              · {ageText}
            </span>
          )}
        </div>
        {onRetry && status !== "loading" && (
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex h-6 shrink-0 items-center gap-1 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface-1)] px-2 text-[11px] font-medium text-zinc-200 transition-colors hover:border-[var(--border-focus)] hover:bg-[var(--surface-3)] hover:text-white"
          >
            <RefreshCw className="h-3 w-3" aria-hidden="true" />
            <span>{tk("retry")}</span>
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      role={status === "error" ? "alert" : "status"}
      className={`flex h-full min-h-[120px] w-full flex-col items-center justify-center gap-2 rounded-[var(--radius-panel)] border border-[var(--border)] bg-[var(--surface-1)] p-4 text-center ${className}`.trim()}
    >
      <div className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface-2)]">
        {renderIcon()}
      </div>
      <div className="max-w-xs space-y-1">
        <p className="text-xs font-medium text-zinc-100">{resolvedTitle}</p>
        {description && <p className="text-[11px] leading-relaxed text-zinc-400">{description}</p>}
        {ageText && (
          <p className="font-mono text-[11px] text-zinc-500 tabular-nums">{ageText}</p>
        )}
      </div>
      {onRetry && status !== "loading" && (
        <button
          type="button"
          onClick={onRetry}
          className="mt-1 inline-flex h-7 items-center gap-1.5 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface-2)] px-3 text-[11px] font-medium text-zinc-100 transition-colors hover:border-[var(--border-focus)] hover:bg-[var(--surface-3)]"
        >
          <RefreshCw className="h-3 w-3" aria-hidden="true" />
          <span>{tk("retry")}</span>
        </button>
      )}
    </div>
  );
}
