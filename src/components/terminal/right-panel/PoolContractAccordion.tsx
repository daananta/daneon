"use client";

import { Check, Copy, ExternalLink } from "lucide-react";
import { formatUsdCompact } from "@/lib/format";
import { useLanguage } from "@/lib/i18n";
import { formatCompactSupply, shortAddr } from "./helpers";

export interface PoolContractAccordionProps {
  marketCapUsd: number | null;
  fdvUsd: number | null;
  reserveUsd: number;
  volToLiq: number | null;
  circulatingSupply: number | null;
  formattedCreatedDate: string;
  baseMint: string;
  poolAddress: string;
  copiedKey: "mint" | "pool" | null;
  onCopy: (text: string, key: "mint" | "pool") => void;
  solscanTokenUrl: string;
  coingeckoUrl: string;
  geckoTerminalUrl: string;
}

export function PoolContractAccordion({
  marketCapUsd,
  fdvUsd,
  reserveUsd,
  volToLiq,
  circulatingSupply,
  formattedCreatedDate,
  baseMint,
  poolAddress,
  copiedKey,
  onCopy,
  solscanTokenUrl,
  coingeckoUrl,
  geckoTerminalUrl,
}: PoolContractAccordionProps) {
  const { t } = useLanguage();

  return (
    <details className="daneon-disclosure nodrag nopan">
      <summary className="text-[11px] font-medium text-zinc-300 hover:text-zinc-100">
        {t("Thông tin pool", "Pool info")}
      </summary>
      <div className="mt-2.5 space-y-2.5">
        <div className="grid grid-cols-2 gap-x-3 gap-y-2 font-mono text-[11px] tabular-nums @[320px]:grid-cols-3">
          <div className="min-w-0">
            <div className="truncate font-sans text-[10.5px] text-zinc-400">
              {t("Vốn hóa", "MCap")}
            </div>
            <div className="mt-0.5 truncate font-semibold text-zinc-100">
              {marketCapUsd !== null ? formatUsdCompact(marketCapUsd) : "—"}
            </div>
          </div>
          <div className="min-w-0">
            <div className="truncate font-sans text-[10.5px] text-zinc-400">
              FDV
            </div>
            <div className="mt-0.5 truncate font-semibold text-zinc-100">
              {fdvUsd !== null ? formatUsdCompact(fdvUsd) : "—"}
            </div>
          </div>
          <div className="min-w-0">
            <div className="truncate font-sans text-[10.5px] text-zinc-400">
              TVL
            </div>
            <div className="mt-0.5 truncate font-semibold text-zinc-100">
              {reserveUsd > 0 ? formatUsdCompact(reserveUsd) : "—"}
            </div>
          </div>
          <div className="min-w-0">
            <div className="truncate font-sans text-[10.5px] text-zinc-400">
              {t("KL/TVL", "Vol/TVL")}
            </div>
            <div className="mt-0.5 truncate font-semibold text-zinc-100">
              {volToLiq != null ? `${volToLiq.toFixed(2)}x` : "—"}
            </div>
          </div>
          <div className="min-w-0">
            <div className="truncate font-sans text-[10.5px] text-zinc-400">
              {t("Lưu hành", "Circ.")}
            </div>
            <div className="mt-0.5 truncate font-semibold text-zinc-200">
              {formatCompactSupply(circulatingSupply)}
            </div>
          </div>
          <div className="min-w-0">
            <div className="truncate font-sans text-[10.5px] text-zinc-400">
              {t("Tạo pool", "Created")}
            </div>
            <div
              title={formattedCreatedDate}
              className="mt-0.5 truncate font-semibold text-zinc-200"
            >
              {formattedCreatedDate}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 border-t border-border/70 pt-2 font-mono text-[11px]">
          <button
            type="button"
            onClick={() => onCopy(baseMint, "mint")}
            title={baseMint}
            className="nodrag nopan inline-flex flex-1 items-center justify-between gap-1 rounded-[var(--radius-control)] border border-border bg-surface-0 px-2 py-1 text-zinc-300 transition-colors hover:border-border-focus hover:text-zinc-100"
          >
            <span className="truncate">
              <span className="text-zinc-500">Mint </span>
              {shortAddr(baseMint)}
            </span>
            {copiedKey === "mint" ? (
              <Check className="h-3 w-3 shrink-0 text-up" aria-hidden="true" />
            ) : (
              <Copy className="h-3 w-3 shrink-0 text-zinc-500" aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            onClick={() => onCopy(poolAddress, "pool")}
            title={poolAddress}
            className="nodrag nopan inline-flex flex-1 items-center justify-between gap-1 rounded-[var(--radius-control)] border border-border bg-surface-0 px-2 py-1 text-zinc-300 transition-colors hover:border-border-focus hover:text-zinc-100"
          >
            <span className="truncate">
              <span className="text-zinc-500">Pool </span>
              {shortAddr(poolAddress)}
            </span>
            {copiedKey === "pool" ? (
              <Check className="h-3 w-3 shrink-0 text-up" aria-hidden="true" />
            ) : (
              <Copy className="h-3 w-3 shrink-0 text-zinc-500" aria-hidden="true" />
            )}
          </button>
        </div>

        <div className="grid grid-cols-3 gap-1.5 text-[11px]">
          <a
            href={solscanTokenUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="nodrag nopan inline-flex items-center justify-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-0 px-1.5 py-1 text-zinc-300 transition-colors hover:border-border-focus hover:text-zinc-100"
          >
            <span>Solscan</span>
            <ExternalLink className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
          </a>
          <a
            href={coingeckoUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="nodrag nopan inline-flex items-center justify-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-0 px-1.5 py-1 text-zinc-300 transition-colors hover:border-border-focus hover:text-zinc-100"
          >
            <span>CoinGecko</span>
            <ExternalLink className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
          </a>
          <a
            href={geckoTerminalUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="nodrag nopan inline-flex items-center justify-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-0 px-1.5 py-1 text-zinc-300 transition-colors hover:border-border-focus hover:text-zinc-100"
          >
            <span>GT Pool</span>
            <ExternalLink className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
          </a>
        </div>
      </div>
    </details>
  );
}
