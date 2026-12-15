"use client";

import { ExternalLink } from "lucide-react";
import { CoinGeckoIcon } from "@/components/ui/CoinGeckoIcon";
import { UiTooltip } from "@/components/ui/Tooltip";
import {
  formatSignedPct,
  formatTokenPrice,
  formatUsdCompact,
} from "@/lib/format";
import { useLanguage } from "@/lib/i18n";
import type {
  TerminalCoinOverview,
  TerminalPoolDetail,
  WindowTxStats,
} from "@/terminal/types";

export interface MarketOverviewTabProps {
  baseSymbol: string;
  poolDetail: TerminalPoolDetail | null;
  coinOverview: TerminalCoinOverview | null;
  livePriceUsd?: number | null;
}

function formatCompactCount(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  return Math.round(value).toLocaleString("en-US");
}

function safeHttpsUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

function pctTone(value: number | null): string {
  if (value === null || !Number.isFinite(value) || value === 0) return "text-zinc-400";
  return value > 0 ? "text-up" : "text-down";
}

interface FlowRow {
  label: string;
  priceChange: number | null;
  volume: number | null;
  tx: WindowTxStats | null;
}

export function MarketOverviewTab({
  baseSymbol,
  poolDetail,
  coinOverview,
  livePriceUsd,
}: MarketOverviewTabProps) {
  const { t } = useLanguage();

  const spotPrice =
    typeof livePriceUsd === "number" && Number.isFinite(livePriceUsd) && livePriceUsd > 0
      ? livePriceUsd
      : poolDetail?.priceUsd ?? null;

  const flowRows: FlowRow[] = poolDetail
    ? [
        {
          label: "5m",
          priceChange: poolDetail.priceChangePct.m5,
          volume: poolDetail.volumeUsd.m5,
          tx: poolDetail.transactions.m5,
        },
        {
          label: "1h",
          priceChange: poolDetail.priceChangePct.h1,
          volume: poolDetail.volumeUsd.h1,
          tx: poolDetail.transactions.h1,
        },
        {
          label: "6h",
          priceChange: poolDetail.priceChangePct.h6,
          volume: poolDetail.volumeUsd.h6,
          tx: poolDetail.transactions.h6,
        },
        {
          label: "24h",
          priceChange: poolDetail.priceChangePct.h24,
          volume: poolDetail.volumeUsd.h24,
          tx: poolDetail.transactions.h24,
        },
      ]
    : [];

  // 1h volume vs prior 5h hourly average (CoinGecko Onchain exit-liquidity fade signal)
  const vol1h = poolDetail?.volumeUsd.h1 ?? null;
  const vol6h = poolDetail?.volumeUsd.h6 ?? null;
  const prior5hAvg =
    vol1h !== null && vol6h !== null && vol6h >= vol1h ? (vol6h - vol1h) / 5 : null;
  const volFadePct =
    vol1h !== null && prior5hAvg !== null && prior5hAvg > 0
      ? ((vol1h - prior5hAvg) / prior5hAvg) * 100
      : null;

  const mcap = coinOverview?.marketCapUsd ?? poolDetail?.marketCapUsd ?? null;
  const fdv = coinOverview?.fdvUsd ?? poolDetail?.fdvUsd ?? null;
  const floatRatioPct =
    mcap !== null && fdv !== null && fdv > 0
      ? Math.min(100, Math.max(0, (mcap / fdv) * 100))
      : null;

  const low24h = coinOverview?.low24hUsd ?? null;
  const high24h = coinOverview?.high24hUsd ?? null;
  const rangePosPct =
    low24h !== null &&
    high24h !== null &&
    spotPrice !== null &&
    high24h > low24h
      ? Math.min(100, Math.max(0, ((spotPrice - low24h) / (high24h - low24h)) * 100))
      : null;

  const reserveUsd = poolDetail?.reserveUsd ?? null;
  const vol24h = poolDetail?.volumeUsd.h24 ?? null;
  const volToLiq =
    reserveUsd !== null && reserveUsd > 0 && vol24h !== null ? vol24h / reserveUsd : null;

  const coingeckoUrl = coinOverview?.coingeckoCoinId
    ? `https://www.coingecko.com/en/coins/${encodeURIComponent(coinOverview.coingeckoCoinId)}`
    : null;
  const officialLinks = [
    coingeckoUrl ? { label: "CoinGecko", href: coingeckoUrl } : null,
    safeHttpsUrl(coinOverview?.links.homepage)
      ? { label: "Web", href: safeHttpsUrl(coinOverview?.links.homepage)! }
      : null,
    safeHttpsUrl(coinOverview?.links.twitter)
      ? { label: "X", href: safeHttpsUrl(coinOverview?.links.twitter)! }
      : null,
    safeHttpsUrl(coinOverview?.links.telegram)
      ? { label: "TG", href: safeHttpsUrl(coinOverview?.links.telegram)! }
      : null,
    safeHttpsUrl(coinOverview?.links.discord)
      ? { label: "Discord", href: safeHttpsUrl(coinOverview?.links.discord)! }
      : null,
  ].filter((item): item is { label: string; href: string } => item !== null);

  if (!poolDetail && !coinOverview) {
    return (
      <div className="flex h-full items-center justify-center p-4 text-xs text-zinc-400">
        {t("Chưa có dữ liệu thị trường CoinGecko cho pool này.", "No CoinGecko market overview available for this pool.")}
      </div>
    );
  }

  return (
    <div
      data-testid="market-overview-tab"
      className="daneon-scroll flex h-full min-h-0 flex-col gap-2 overflow-y-auto p-2 text-xs tabular-nums"
    >
      <div className="grid grid-cols-1 gap-2 @[640px]:grid-cols-2">
        {/* Block 1: Multi-Window Orderflow & Liquidity Fade (CoinGecko Onchain) */}
        <div className="rounded-[var(--radius-control)] border border-border bg-surface-0 p-2">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-zinc-200">
              {t("Dòng tiền đa khung", "Orderflow")}
            </span>
            {volFadePct !== null ? (
              <UiTooltip
                content={t(
                  `Volume 1h (${formatUsdCompact(vol1h)}) so với trung bình mỗi giờ của 5h trước (${formatUsdCompact(prior5hAvg)}).`,
                  `1h volume (${formatUsdCompact(vol1h)}) vs prior 5h hourly average (${formatUsdCompact(prior5hAvg)}).`,
                )}
              >
                <span
                  data-testid="market-vol-fade"
                  className={`cursor-help rounded border px-1.5 py-0.5 font-mono text-[10px] font-medium ${
                    volFadePct <= -50
                      ? "border-amber-400/35 bg-amber-400/10 text-amber-300"
                      : volFadePct >= 25
                        ? "border-up/30 bg-up/10 text-up"
                        : "border-border bg-surface-1 text-zinc-400"
                  }`}
                >
                  {t("Vol 1h/5h:", "1h vs 5h:")} {formatSignedPct(volFadePct)}
                </span>
              </UiTooltip>
            ) : (
              <span className="font-mono text-[10px] text-zinc-500">
                {poolDetail?.dexName ?? "DEX"}
              </span>
            )}
          </div>

          {flowRows.length > 0 ? (
            <table className="w-full border-collapse font-mono text-[11px]">
              <thead>
                <tr className="border-b border-border/60 text-left text-[10px] text-zinc-500">
                  <th className="py-1 pr-2 font-medium">{t("Khung", "Win")}</th>
                  <th className="py-1 pr-2 text-right font-medium">Δ%</th>
                  <th className="py-1 pr-2 text-right font-medium">Vol</th>
                  <th className="py-1 pr-2 font-medium">{t("Mua / Bán", "Buy / Sell")}</th>
                  <th className="py-1 text-right font-medium">{t("Ví", "Traders")}</th>
                </tr>
              </thead>
              <tbody>
                {flowRows.map((row) => {
                  const buys = row.tx?.buys ?? null;
                  const sells = row.tx?.sells ?? null;
                  const totalTx = (buys ?? 0) + (sells ?? 0);
                  const buyPct =
                    buys !== null && sells !== null && totalTx > 0
                      ? Math.round((buys / totalTx) * 100)
                      : null;
                  const buyers = row.tx?.buyers ?? null;
                  const sellers = row.tx?.sellers ?? null;
                  return (
                    <tr
                      key={row.label}
                      className="border-b border-border/40 last:border-b-0"
                    >
                      <td className="py-1 pr-2 font-semibold text-zinc-300">
                        {row.label}
                      </td>
                      <td className={`py-1 pr-2 text-right ${pctTone(row.priceChange)}`}>
                        {formatSignedPct(row.priceChange)}
                      </td>
                      <td className="py-1 pr-2 text-right text-zinc-200">
                        {formatUsdCompact(row.volume)}
                      </td>
                      <td className="py-1 pr-2">
                        {buyPct !== null ? (
                          <div className="flex items-center gap-1.5">
                            <span className="text-[10px] text-up">{buys}</span>
                            <div className="flex h-1.5 w-12 overflow-hidden rounded-full bg-surface-2">
                              <div
                                className="bg-up"
                                style={{ width: `${buyPct}%` }}
                              />
                              <div
                                className="bg-down"
                                style={{ width: `${100 - buyPct}%` }}
                              />
                            </div>
                            <span className="text-[10px] text-down">{sells}</span>
                          </div>
                        ) : (
                          <span className="text-zinc-500">—</span>
                        )}
                      </td>
                      <td className="py-1 text-right text-[10.5px]">
                        {buyers !== null || sellers !== null ? (
                          <span>
                            <span className="text-up">{buyers ?? "—"}</span>
                            <span className="text-zinc-600">/</span>
                            <span className="text-down">{sellers ?? "—"}</span>
                          </span>
                        ) : (
                          <span className="text-zinc-500">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <div className="py-3 text-center text-[11px] text-zinc-500">
              {t("Đang chờ dữ liệu khung thời gian.", "Waiting for multi-window flow.")}
            </div>
          )}
        </div>

        {/* Block 2: Valuation, 24h Range, ATH/ATL & Float (CoinGecko Pro) */}
        <div className="rounded-[var(--radius-control)] border border-border bg-surface-0 p-2">
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] font-semibold text-zinc-200">
                {baseSymbol} {t("Định giá", "Valuation")}
              </span>
              {coinOverview?.marketCapRank !== null &&
                coinOverview?.marketCapRank !== undefined && (
                  <span className="rounded border border-border bg-surface-1 px-1 py-0.2 font-mono text-[10px] text-zinc-300">
                    #{coinOverview.marketCapRank}
                  </span>
                )}
            </div>
            <div className="flex items-center gap-1.5 font-mono text-[10px]">
              {coinOverview?.priceChange7dPct !== null &&
                coinOverview?.priceChange7dPct !== undefined && (
                  <span className="text-zinc-400">
                    7d{" "}
                    <b className={pctTone(coinOverview.priceChange7dPct)}>
                      {formatSignedPct(coinOverview.priceChange7dPct)}
                    </b>
                  </span>
                )}
              {coinOverview?.priceChange30dPct !== null &&
                coinOverview?.priceChange30dPct !== undefined && (
                  <span className="text-zinc-400">
                    30d{" "}
                    <b className={pctTone(coinOverview.priceChange30dPct)}>
                      {formatSignedPct(coinOverview.priceChange30dPct)}
                    </b>
                  </span>
                )}
            </div>
          </div>

          {/* 24h Price Range Bar */}
          {low24h !== null && high24h !== null && rangePosPct !== null && (
            <div className="mb-2">
              <div className="mb-1 flex items-center justify-between font-mono text-[10px] text-zinc-400">
                <span>24h L {formatTokenPrice(low24h)}</span>
                <span>24h H {formatTokenPrice(high24h)}</span>
              </div>
              <div className="relative h-1.5 w-full rounded-full bg-surface-2">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-down/70 via-zinc-400/70 to-up/80"
                  style={{ width: `${rangePosPct}%` }}
                />
                <span
                  aria-hidden="true"
                  className="absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-surface-0 bg-zinc-100 shadow"
                  style={{ left: `${rangePosPct}%` }}
                />
              </div>
            </div>
          )}

          {/* Compact 2x2 Trader Metrics */}
          <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px]">
            <div className="rounded border border-border/60 bg-surface-1 px-2 py-1">
              <div className="text-[10px] text-zinc-500">
                {coinOverview?.athUsd ? "ATH" : t("Thanh khoản", "Pool TVL")}
              </div>
              <div className="flex items-baseline justify-between gap-1">
                <span className="font-semibold text-zinc-100">
                  {coinOverview?.athUsd
                    ? formatTokenPrice(coinOverview.athUsd)
                    : formatUsdCompact(reserveUsd)}
                </span>
                {coinOverview?.athChangePct !== null &&
                  coinOverview?.athChangePct !== undefined && (
                    <span className={`text-[10px] ${pctTone(coinOverview.athChangePct)}`}>
                      {formatSignedPct(coinOverview.athChangePct)}
                    </span>
                  )}
              </div>
            </div>

            <div className="rounded border border-border/60 bg-surface-1 px-2 py-1">
              <div className="text-[10px] text-zinc-500">
                {coinOverview?.atlUsd ? "ATL" : "Vol / TVL"}
              </div>
              <div className="flex items-baseline justify-between gap-1">
                <span className="font-semibold text-zinc-100">
                  {coinOverview?.atlUsd
                    ? formatTokenPrice(coinOverview.atlUsd)
                    : volToLiq !== null
                      ? `${volToLiq.toFixed(2)}x`
                      : "—"}
                </span>
                {coinOverview?.atlChangePct !== null &&
                  coinOverview?.atlChangePct !== undefined && (
                    <span className={`text-[10px] ${pctTone(coinOverview.atlChangePct)}`}>
                      {formatSignedPct(coinOverview.atlChangePct)}
                    </span>
                  )}
              </div>
            </div>

            <div className="rounded border border-border/60 bg-surface-1 px-2 py-1">
              <div className="flex items-center justify-between text-[10px] text-zinc-500">
                <span>MCap / FDV</span>
                {floatRatioPct !== null && (
                  <span
                    className={
                      floatRatioPct < 35 ? "font-semibold text-amber-300" : "text-zinc-300"
                    }
                  >
                    {floatRatioPct.toFixed(0)}%
                  </span>
                )}
              </div>
              <div className="truncate font-semibold text-zinc-100">
                {formatUsdCompact(mcap)}{" "}
                <span className="font-normal text-zinc-500">/ {formatUsdCompact(fdv)}</span>
              </div>
            </div>

            <div className="rounded border border-border/60 bg-surface-1 px-2 py-1">
              <div className="text-[10px] text-zinc-500">
                {t("Lưu hành / Tổng", "Circ / Max")}
              </div>
              <div className="truncate font-semibold text-zinc-100">
                {coinOverview?.circulatingSupply !== null &&
                coinOverview?.circulatingSupply !== undefined ? (
                  <>
                    {formatCompactCount(coinOverview.circulatingSupply)}{" "}
                    <span className="font-normal text-zinc-500">
                      /{" "}
                      {coinOverview.maxSupply !== null
                        ? formatCompactCount(coinOverview.maxSupply)
                        : coinOverview.totalSupply !== null
                          ? formatCompactCount(coinOverview.totalSupply)
                          : "∞"}
                    </span>
                  </>
                ) : (
                  "—"
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Compact CoinGecko Attribution, GT Score, Categories & Official Links */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-border/70 bg-surface-0 px-2.5 py-1.5 text-[11px]">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 font-medium text-zinc-300">
            <CoinGeckoIcon size={13} />
            <span>CoinGecko Pro</span>
          </span>
          {coinOverview?.gtScore !== null && coinOverview?.gtScore !== undefined && (
            <span className="rounded border border-border bg-surface-1 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">
              GT {coinOverview.gtScore.toFixed(1)}/100
            </span>
          )}
          {coinOverview?.categories.slice(0, 3).map((cat) => (
            <span
              key={cat}
              className="rounded border border-border/60 bg-surface-1 px-1.5 py-0.5 text-[10px] text-zinc-400"
            >
              {cat}
            </span>
          ))}
        </div>

        {officialLinks.length > 0 && (
          <div className="flex shrink-0 flex-wrap items-center gap-2 font-mono text-[10.5px]">
            {officialLinks.map((link) => (
              <a
                key={link.label}
                href={link.href}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-0.5 text-zinc-400 transition-colors hover:text-accent"
              >
                <span>{link.label}</span>
                <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
              </a>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
