"use client";

import { useState } from "react";
import { Minimize2, Sparkles, Star } from "lucide-react";
import { UiTooltip } from "@/components/ui/Tooltip";
import { formatSignedPct, formatTokenPrice, formatUsdCompact } from "@/lib/format";
import { useLanguage } from "@/lib/i18n";
import type { SolanaPool } from "@/lib/types";
import type { TerminalCoinOverview, TerminalPoolDetail } from "@/terminal/types";

export interface TerminalHeaderStripProps {
  pool: SolanaPool | null;
  poolDetail: TerminalPoolDetail | null;
  coinOverview: TerminalCoinOverview | null;
  loading?: boolean;
  isWatchlisted: boolean;
  onToggleWatchlist: () => void;
  onAnalyzeInWhiteboard?: () => void;
  onShrink?: () => void;
  onClose?: () => void;
  onFocusWindow?: () => void;
  inCanvas?: boolean;
  shrinkHint?: string;
  livePriceUsd?: number | null;
  liveTickDirection?: "up" | "down" | "flat";
  updatedAt?: number | null;
  isStale?: boolean;
  onRetry?: () => void;
  compact?: boolean;
  error?: string | null;
}

function shortenDex(dexName: string): string {
  const clean = dexName.trim();
  if (/raydium/i.test(clean)) return "Raydium";
  if (/orca/i.test(clean)) return "Orca";
  if (/meteora/i.test(clean)) return "Meteora";
  if (/pumpswap|pump/i.test(clean)) return "PumpSwap";
  if (/phoenix/i.test(clean)) return "Phoenix";
  if (/lifinity/i.test(clean)) return "Lifinity";
  return clean.split(" ")[0] || "DEX";
}

export function TerminalHeaderStrip({
  pool,
  poolDetail,
  coinOverview,
  loading = false,
  isWatchlisted,
  onToggleWatchlist,
  onAnalyzeInWhiteboard,
  onShrink,
  onClose,
  inCanvas = false,
  livePriceUsd,
  liveTickDirection,
  compact = false,
}: TerminalHeaderStripProps) {
  const { t } = useLanguage();
  const [failedImgSrc, setFailedImgSrc] = useState<string | null>(null);

  const handleCollapse = onClose ?? onShrink;

  const baseSymbol = poolDetail?.baseToken.symbol ?? pool?.baseSymbol ?? "—";
  const quoteSymbol = poolDetail?.quoteToken.symbol ?? pool?.quoteSymbol ?? "USDC";
  const tokenName =
    coinOverview?.name ??
    poolDetail?.baseToken.name ??
    pool?.baseSymbol ??
    t("Đang tải thị trường...", "Loading market...");
  const dexName = poolDetail?.dexName ?? pool?.dexName ?? "Solana DEX";
  const feeTierBps = poolDetail?.feeTierBps ?? pool?.feeTierBps ?? 25;
  const feePctLabel = `${(feeTierBps / 100).toFixed(2)}%`;

  const imageUrl =
    poolDetail?.baseToken.imageUrl ??
    coinOverview?.imageUrl ??
    pool?.baseImageUrl ??
    null;
  const showImage = Boolean(imageUrl && failedImgSrc !== imageUrl);

  const hasLiveTick =
    typeof livePriceUsd === "number" &&
    Number.isFinite(livePriceUsd) &&
    livePriceUsd > 0;
  const priceUsd = hasLiveTick
    ? livePriceUsd
    : (poolDetail?.priceUsd ?? pool?.priceUsd ?? 0);
  const change24h = poolDetail?.priceChangePct.h24 ?? pool?.priceChange24h ?? 0;
  const volume24h = poolDetail?.volumeUsd.h24 ?? pool?.volume24hUsd ?? 0;
  const reserveUsd = poolDetail?.reserveUsd ?? pool?.reserveUsd ?? 0;
  const marketCapUsd =
    coinOverview?.marketCapUsd ?? poolDetail?.marketCapUsd ?? null;
  const fdvUsd = coinOverview?.fdvUsd ?? poolDetail?.fdvUsd ?? pool?.fdvUsd ?? null;
  const high24h = coinOverview?.high24hUsd ?? null;
  const low24h = coinOverview?.low24hUsd ?? null;
  const rank = coinOverview?.marketCapRank ?? null;

  const isPositive = change24h >= 0;

  return (
    <div
      className={`@container flex shrink-0 items-center justify-between gap-x-3 gap-y-1 border-b border-border bg-surface-1 px-3 py-1.5 ${
        inCanvas ? "cursor-grab select-none active:cursor-grabbing" : "flex-wrap"
      }`}
    >
      {/* Left: Compact Single-Row Avatar + Pair + Rank + Star + DEX/Fee + Live Price */}
      <div className="flex min-w-0 items-center gap-2">
        <div
          title={tokenName}
          className="relative flex h-6 w-6 shrink-0 items-center justify-center overflow-hidden rounded-full border border-border bg-surface-2"
        >
          {showImage && imageUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={imageUrl}
              alt={baseSymbol}
              loading="lazy"
              referrerPolicy="no-referrer"
              onError={() => setFailedImgSrc(imageUrl)}
              className="h-full w-full object-cover"
            />
          ) : (
            <span className="font-mono text-[10px] font-semibold text-accent">
              {baseSymbol.slice(0, 3).toUpperCase()}
            </span>
          )}
        </div>

        <div className="flex min-w-0 items-center gap-1.5">
          <h1
            title={tokenName}
            className="truncate text-sm font-semibold tracking-tight text-zinc-100"
          >
            {baseSymbol}
            <span className="font-normal text-zinc-500">/{quoteSymbol}</span>
          </h1>

          {rank !== null && rank > 0 && (
            <span className="rounded-[var(--radius-control)] bg-surface-2 px-1 py-0.5 font-mono text-[10px] font-medium leading-none tabular-nums text-zinc-400">
              #{rank}
            </span>
          )}

          <UiTooltip
            content={
              isWatchlisted
                ? t("Bỏ khỏi danh sách theo dõi", "Remove from Watchlist")
                : t("Thêm vào danh sách theo dõi", "Add to Watchlist")
            }
          >
            <button
              type="button"
              onClick={onToggleWatchlist}
              aria-label={
                isWatchlisted
                  ? t("Bỏ khỏi danh sách theo dõi", "Remove from Watchlist")
                  : t("Thêm vào danh sách theo dõi", "Add to Watchlist")
              }
              className={`nodrag nopan rounded p-0.5 transition-colors ${
                isWatchlisted
                  ? "text-amber-400 hover:text-amber-300"
                  : "text-zinc-500 hover:text-zinc-200"
              }`}
            >
              <Star
                className={`h-3.5 w-3.5 ${isWatchlisted ? "fill-amber-400" : ""}`}
                aria-hidden="true"
              />
            </button>
          </UiTooltip>

          <span className="hidden @[560px]:inline-flex rounded-[var(--radius-control)] bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] leading-none text-zinc-400">
            {shortenDex(dexName)} · {feePctLabel}
          </span>
        </div>

        {/* Hero Live Price + 24h % Pill */}
        <div className="ml-0.5 flex items-center gap-1.5 border-l border-border pl-2.5">
          {priceUsd > 0 ? (
            <>
              <div className="flex items-center gap-1.5">
                {hasLiveTick && (
                  <span
                    aria-hidden="true"
                    className={`h-1.5 w-1.5 shrink-0 animate-pulse rounded-full ${
                      liveTickDirection === "down"
                        ? "bg-down"
                        : liveTickDirection === "up"
                          ? "bg-up"
                          : "bg-accent"
                    }`}
                  />
                )}
                <span
                  className={`font-mono text-base font-bold leading-none tracking-tight tabular-nums transition-colors duration-200 ${
                    hasLiveTick && liveTickDirection === "up"
                      ? "text-up"
                      : hasLiveTick && liveTickDirection === "down"
                        ? "text-down"
                        : "text-white"
                  }`}
                >
                  {formatTokenPrice(priceUsd)}
                </span>
              </div>
              <span
                className={`rounded-[var(--radius-control)] px-1.5 py-0.5 font-mono text-[11px] font-medium leading-none tabular-nums ${
                  isPositive ? "bg-up/12 text-up" : "bg-down/12 text-down"
                }`}
              >
                {formatSignedPct(change24h)}
              </span>
            </>
          ) : (
            <div className="h-5 w-20 animate-pulse rounded bg-surface-2" />
          )}
        </div>
      </div>

      {/* Right KPI Strip + Provenance Popover + Controls */}
      <div className="flex shrink-0 items-center gap-x-3 gap-y-1">
        {!compact && (
          <div className="hidden @[640px]:flex items-center gap-3 leading-tight tabular-nums">
            <div className="hidden @[860px]:block">
              <div className="text-[10px] text-zinc-500">
                {t("Cao 24h", "24h High")}
              </div>
              <div className="font-mono text-[11px] font-medium text-zinc-200">
                {high24h !== null ? formatTokenPrice(high24h) : loading ? "…" : "—"}
              </div>
            </div>
            <div className="hidden @[860px]:block">
              <div className="text-[10px] text-zinc-500">
                {t("Thấp 24h", "24h Low")}
              </div>
              <div className="font-mono text-[11px] font-medium text-zinc-200">
                {low24h !== null ? formatTokenPrice(low24h) : loading ? "…" : "—"}
              </div>
            </div>
            <div>
              <div className="text-[10px] text-zinc-500">
                {t("KL 24h", "24h Vol")}
              </div>
              <div className="font-mono text-[11px] font-medium text-zinc-200">
                {volume24h > 0 ? formatUsdCompact(volume24h) : "—"}
              </div>
            </div>
            <div>
              <div className="text-[10px] text-zinc-500">
                {t("Thanh khoản", "Liquidity")}
              </div>
              <div className="font-mono text-[11px] font-medium text-zinc-200">
                {reserveUsd > 0 ? formatUsdCompact(reserveUsd) : "—"}
              </div>
            </div>
            <div>
              <div className="text-[10px] text-zinc-500">
                {marketCapUsd !== null ? t("Vốn hóa", "MCap") : "FDV"}
              </div>
              <div className="font-mono text-[11px] font-medium text-zinc-200">
                {marketCapUsd !== null
                  ? formatUsdCompact(marketCapUsd)
                  : fdvUsd !== null
                    ? formatUsdCompact(fdvUsd)
                    : "—"}
              </div>
            </div>
          </div>
        )}

        {(handleCollapse || onAnalyzeInWhiteboard) && (
          <div className="nodrag nopan flex items-center gap-1.5 border-l border-border pl-2.5">
            {handleCollapse ? (
              <UiTooltip content={t("Thu gọn", "Collapse")}>
                <button
                  type="button"
                  onClick={handleCollapse}
                  aria-label={t("Thu gọn", "Collapse")}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-border bg-surface-2 text-zinc-300 transition-colors hover:border-border-focus hover:bg-surface-3 hover:text-accent"
                >
                  <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </UiTooltip>
            ) : onAnalyzeInWhiteboard ? (
              <UiTooltip content={t("Phân tích AI", "AI Analysis")}>
                <button
                  type="button"
                  onClick={onAnalyzeInWhiteboard}
                  aria-label={t("Phân tích AI", "AI Analysis")}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-border bg-surface-2 text-accent transition-colors hover:border-border-focus hover:bg-surface-3"
                >
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </UiTooltip>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}
