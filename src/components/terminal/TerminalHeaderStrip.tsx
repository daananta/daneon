"use client";

import { useState } from "react";
import { Minimize2, Sparkles, Star } from "lucide-react";
import type { SolanaPool } from "@/lib/types";
import type { TerminalCoinOverview, TerminalPoolDetail } from "@/terminal/types";
import { formatSignedPct, formatTokenPrice, formatUsdCompact } from "@/lib/format";
import { useLanguage } from "@/lib/i18n";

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
  const marketCapUsd = coinOverview?.marketCapUsd ?? poolDetail?.marketCapUsd ?? null;
  const fdvUsd = coinOverview?.fdvUsd ?? poolDetail?.fdvUsd ?? pool?.fdvUsd ?? null;
  const high24h = coinOverview?.high24hUsd ?? null;
  const low24h = coinOverview?.low24hUsd ?? null;
  const rank = coinOverview?.marketCapRank ?? null;

  const isPositive = change24h >= 0;

  return (
    <div
      className={`flex shrink-0 items-center justify-between gap-x-3 gap-y-1.5 border-b border-white/[0.07] bg-[#0b0d13] px-3.5 py-2 ${
        inCanvas ? "cursor-grab select-none active:cursor-grabbing" : "flex-wrap px-4 py-2.5"
      }`}
    >
      {/* Left: Avatar + Pair + Rank + DEX/Fee + Watchlist Star + Live Price */}
      <div className="flex min-w-0 items-center gap-2.5">
        <div className="relative flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-full border border-white/[0.1] bg-[#131722]">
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
            <span className="font-mono text-[11px] font-semibold text-sky-300">
              {baseSymbol.slice(0, 3).toUpperCase()}
            </span>
          )}
        </div>

        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <h1 className="truncate text-sm font-semibold tracking-tight text-white">
              {baseSymbol}
              <span className="font-normal text-zinc-500"> / {quoteSymbol}</span>
            </h1>

            {rank !== null && rank > 0 && (
              <span className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums text-zinc-300">
                #{rank}
              </span>
            )}

            <button
              type="button"
              onClick={onToggleWatchlist}
              title={
                isWatchlisted
                  ? t("Bỏ khỏi danh sách theo dõi", "Remove from Watchlist")
                  : t("Thêm vào danh sách theo dõi", "Add to Watchlist")
              }
              aria-label={
                isWatchlisted
                  ? t("Bỏ khỏi danh sách theo dõi", "Remove from Watchlist")
                  : t("Thêm vào danh sách theo dõi", "Add to Watchlist")
              }
              className={`nodrag nopan rounded p-0.5 transition ${
                isWatchlisted
                  ? "text-amber-400 hover:text-amber-300"
                  : "text-zinc-600 hover:text-zinc-300"
              }`}
            >
              <Star className={`h-3.5 w-3.5 ${isWatchlisted ? "fill-amber-400" : ""}`} />
            </button>
          </div>

          <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-zinc-500">
            <span className="max-w-[120px] truncate text-zinc-400">{tokenName}</span>
            <span className="text-zinc-700">·</span>
            <span className="rounded bg-white/[0.04] px-1.5 py-0.25 font-mono text-[10px] text-zinc-400">
              {shortenDex(dexName)} · {feePctLabel}
            </span>
          </div>
        </div>

        {/* Center-Left: Live Price + 24h % Pill */}
        <div className="ml-1 flex items-center gap-2 border-l border-white/[0.07] pl-3">
          {priceUsd > 0 ? (
            <>
              <div className="flex items-center gap-1.5">
                {hasLiveTick && (
                  <span
                    title={t("Giá trực tiếp mỗi 1 giây", "Live 1-second price tick")}
                    className={`h-2 w-2 shrink-0 animate-pulse rounded-full ${
                      liveTickDirection === "down"
                        ? "bg-rose-400"
                        : "bg-emerald-400"
                    }`}
                  />
                )}
                <span
                  className={`font-mono text-lg font-bold tracking-tight tabular-nums transition-colors duration-200 ${
                    hasLiveTick && liveTickDirection === "up"
                      ? "text-emerald-300"
                      : hasLiveTick && liveTickDirection === "down"
                        ? "text-rose-300"
                        : "text-white"
                  }`}
                >
                  {formatTokenPrice(priceUsd)}
                </span>
              </div>
              <span
                className={`rounded-md px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums ${
                  isPositive
                    ? "bg-emerald-400/12 text-emerald-400"
                    : "bg-rose-400/12 text-rose-400"
                }`}
              >
                {formatSignedPct(change24h)}
              </span>
            </>
          ) : (
            <div className="h-6 w-24 animate-pulse rounded bg-white/[0.06]" />
          )}
        </div>
      </div>

      {/* Right KPI Strip + Canvas Controls */}
      <div className="flex shrink-0 items-center gap-x-3 gap-y-1">
        <div
          className={`${
            inCanvas ? "flex" : "hidden 2xl:flex"
          } items-center gap-3 text-xs tabular-nums`}
        >
          <div>
            <div className="text-[9.5px] text-zinc-500">{t("Cao 24h", "24h High")}</div>
            <div className="font-mono text-[11px] text-zinc-200">
              {high24h !== null ? formatTokenPrice(high24h) : loading ? "…" : "—"}
            </div>
          </div>
          <div>
            <div className="text-[9.5px] text-zinc-500">{t("Thấp 24h", "24h Low")}</div>
            <div className="font-mono text-[11px] text-zinc-200">
              {low24h !== null ? formatTokenPrice(low24h) : loading ? "…" : "—"}
            </div>
          </div>
          <div>
            <div className="text-[9.5px] text-zinc-500">{t("KL 24h", "24h Vol")}</div>
            <div className="font-mono text-[11px] text-zinc-200">
              {volume24h > 0 ? formatUsdCompact(volume24h) : "—"}
            </div>
          </div>
          <div>
            <div className="text-[9.5px] text-zinc-500">
              {t("Thanh khoản", "Liquidity")}
            </div>
            <div className="font-mono text-[11px] text-zinc-200">
              {reserveUsd > 0 ? formatUsdCompact(reserveUsd) : "—"}
            </div>
          </div>
          <div>
            <div className="text-[9.5px] text-zinc-500">
              {marketCapUsd !== null ? t("Vốn hóa", "MCap") : "FDV"}
            </div>
            <div className="font-mono text-[11px] text-zinc-200">
              {marketCapUsd !== null
                ? formatUsdCompact(marketCapUsd)
                : fdvUsd !== null
                  ? formatUsdCompact(fdvUsd)
                  : "—"}
            </div>
          </div>
        </div>

        {handleCollapse ? (
          <div className="nodrag nopan flex items-center gap-1.5 border-l border-white/[0.07] pl-2.5">
            <button
              type="button"
              onClick={handleCollapse}
              title={t("Thu gọn", "Collapse")}
              aria-label={t("Thu gọn", "Collapse")}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-sky-400/30 bg-sky-400/12 text-sky-200 transition hover:border-sky-400/50 hover:bg-sky-400/20 hover:text-white"
            >
              <Minimize2 className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : onAnalyzeInWhiteboard ? (
          <button
            type="button"
            onClick={onAnalyzeInWhiteboard}
            title={t("Phân tích AI", "AI Analysis")}
            aria-label={t("Phân tích AI", "AI Analysis")}
            className="nodrag nopan flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-sky-400/25 bg-sky-400/10 text-sky-300 transition hover:border-sky-400/40 hover:bg-sky-400/20 hover:text-sky-200"
          >
            <Sparkles className="h-3.5 w-3.5" />
          </button>
        ) : null}
      </div>
    </div>
  );
}
