"use client";

import React, { useEffect, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Clock, ExternalLink, Info } from "lucide-react";
import { useLanguage } from "@/lib/i18n";

export interface ProvenancePopoverSource {
  label: string;
  href: string;
  detail?: string;
}

export interface ProvenancePopoverProps {
  sources: ProvenancePopoverSource[];
  updatedAt?: number | null;
  isStale?: boolean;
  className?: string;
}

function isSafeExternalUrl(href: string): boolean {
  return href.startsWith("https://") || href.startsWith("http://");
}

export function ProvenancePopover({
  sources,
  updatedAt,
  isStale = false,
  className = "",
}: ProvenancePopoverProps): React.JSX.Element {
  const { tk } = useLanguage();
  const [open, setOpen] = useState(false);
  const [nowMs, setNowMs] = useState<number | null>(null);

  useEffect(() => {
    if (!open || updatedAt == null || !Number.isFinite(updatedAt)) return;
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
  }, [open, updatedAt]);

  const secondsAgo =
    nowMs !== null && updatedAt != null && Number.isFinite(updatedAt)
      ? Math.max(0, Math.floor((nowMs - updatedAt) / 1_000))
      : null;

  const stop = (e: React.SyntheticEvent) => {
    e.stopPropagation();
  };

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={tk("dataSources")}
          title={tk("dataSources")}
          onClick={stop}
          onPointerDown={stop}
          className={`nodrag nopan relative inline-flex h-6 w-6 min-h-6 min-w-6 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface-2)] text-zinc-400 transition-colors hover:border-[var(--border-focus)] hover:bg-[var(--surface-3)] hover:text-zinc-100 ${className}`.trim()}
        >
          <Info className="h-3.5 w-3.5" aria-hidden="true" />
          {isStale && (
            <span
              aria-hidden="true"
              className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full border border-[var(--surface-1)] bg-amber-400"
            />
          )}
        </button>
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Content
          side="bottom"
          align="end"
          sideOffset={6}
          collisionPadding={12}
          onClick={stop}
          onPointerDown={stop}
          className="nodrag nopan z-[120] w-72 rounded-[var(--radius-panel)] border border-[var(--border)] bg-[var(--surface-2)] p-3 text-xs text-zinc-200 shadow-2xl"
        >
          <div className="mb-2 flex items-center justify-between gap-2 border-b border-[var(--border)] pb-2">
            <span className="text-xs font-semibold text-zinc-100">{tk("dataSources")}</span>
            {secondsAgo !== null && (
              <span
                className={`inline-flex items-center gap-1 font-mono text-[11px] tabular-nums ${
                  isStale ? "text-amber-400" : "text-zinc-400"
                }`}
              >
                <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
                {tk("updatedSecondsAgo", { s: secondsAgo })}
              </span>
            )}
          </div>

          {isStale && (
            <div className="mb-2 rounded-[var(--radius-control)] border border-amber-400/25 bg-amber-400/[0.08] px-2 py-1 text-[11px] text-amber-200">
              {tk("dataStale")}
            </div>
          )}

          {sources.length === 0 ? (
            <p className="text-[11px] text-zinc-400">{tk("noData")}</p>
          ) : (
            <ul className="space-y-1.5">
              {sources.map((src, idx) => {
                const safe = isSafeExternalUrl(src.href);
                return (
                  <li
                    key={`${src.label}-${idx}`}
                    className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface-1)] px-2.5 py-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-[11px] font-medium text-zinc-100">
                        {src.label}
                      </span>
                      {safe && (
                        <a
                          href={src.href}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-[var(--accent)] hover:underline"
                        >
                          <span>{tk("verifySource")}</span>
                          <ExternalLink className="h-3 w-3" aria-hidden="true" />
                        </a>
                      )}
                    </div>
                    {src.detail && (
                      <p className="mt-0.5 text-[11px] leading-snug text-zinc-400">{src.detail}</p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
