"use client";

import React from "react";
import * as RadixTooltip from "@radix-ui/react-tooltip";

export interface UiTooltipProps {
  content: React.ReactNode;
  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";
  sideOffset?: number;
  disabled?: boolean;
  children: React.ReactNode;
}

export function UiTooltip({
  content,
  side = "top",
  align = "center",
  sideOffset = 6,
  disabled = false,
  children,
}: UiTooltipProps): React.JSX.Element {
  if (disabled || content === null || content === undefined || content === "") {
    return <>{children}</>;
  }

  return (
    <RadixTooltip.Root>
      <RadixTooltip.Trigger asChild>{children}</RadixTooltip.Trigger>
      <RadixTooltip.Portal>
        <RadixTooltip.Content
          side={side}
          align={align}
          sideOffset={sideOffset}
          collisionPadding={8}
          className="z-[130] max-w-xs rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1.5 text-[11px] leading-snug text-zinc-100 shadow-xl select-none"
        >
          {content}
          <RadixTooltip.Arrow className="fill-[var(--surface-2)]" width={8} height={4} />
        </RadixTooltip.Content>
      </RadixTooltip.Portal>
    </RadixTooltip.Root>
  );
}
