"use client";

import React from "react";
import { ExternalLink } from "lucide-react";

export type ProvenanceSource =
  | "coingecko"
  | "geckoterminal"
  | "solscan"
  | "solana-rpc"
  | "jupiter"
  | "x-live";

export interface ProvenanceBadgeProps {
  source: ProvenanceSource;
  href?: string;
  label?: string;
  title?: string;
  compact?: boolean;
}

const SOURCE_META: Record<
  ProvenanceSource,
  { defaultLabel: string; defaultTitle: string; dotClass: string }
> = {
  coingecko: {
    defaultLabel: "CG Pro",
    defaultTitle: "Verified live data via CoinGecko Analyst Pro API",
    dotClass: "bg-emerald-400",
  },
  geckoterminal: {
    defaultLabel: "GT",
    defaultTitle: "Inspect live DEX pool on GeckoTerminal",
    dotClass: "bg-sky-400",
  },
  solscan: {
    defaultLabel: "Solscan",
    defaultTitle: "Verify on-chain on Solscan",
    dotClass: "bg-violet-400",
  },
  "solana-rpc": {
    defaultLabel: "RPC",
    defaultTitle: "Decoded directly from Solana Mainnet JSON-RPC",
    dotClass: "bg-cyan-400",
  },
  jupiter: {
    defaultLabel: "Jupiter",
    defaultTitle: "Live multi-hop routing via Jupiter Swap v1",
    dotClass: "bg-amber-400",
  },
  "x-live": {
    defaultLabel: "X Live",
    defaultTitle: "Verify live community & catalyst posts on X",
    dotClass: "bg-zinc-300",
  },
};

function isSafeExternalHref(href?: string): href is string {
  if (!href) return false;
  return href.startsWith("https://") || href.startsWith("http://");
}

export function ProvenanceBadge({
  source,
  href,
  label,
  title,
  compact = false,
}: ProvenanceBadgeProps): React.JSX.Element {
  const meta = SOURCE_META[source];
  const resolvedLabel = label?.trim() || meta.defaultLabel;
  const resolvedTitle = title?.trim() || meta.defaultTitle;
  const hasHref = isSafeExternalHref(href);

  const baseClasses = [
    "font-mono rounded border border-white/[0.08] bg-white/[0.03] text-zinc-400",
    "inline-flex items-center gap-1 nodrag nopan transition-colors leading-none shrink-0",
    compact ? "text-[9px] px-1 py-0.5" : "text-[9.5px] px-1.5 py-0.5",
    hasHref ? "hover:border-sky-400/35 hover:text-zinc-100 cursor-pointer" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const stop = (e: React.SyntheticEvent) => {
    e.stopPropagation();
  };

  if (hasHref) {
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        title={resolvedTitle}
        onClick={stop}
        onPointerDown={stop}
        className={baseClasses}
      >
        <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${meta.dotClass}`} />
        <span>{resolvedLabel}</span>
        <ExternalLink className="h-2.5 w-2.5 shrink-0 opacity-75" />
      </a>
    );
  }

  return (
    <span title={resolvedTitle} onClick={stop} onPointerDown={stop} className={baseClasses}>
      <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${meta.dotClass}`} />
      <span>{resolvedLabel}</span>
    </span>
  );
}
