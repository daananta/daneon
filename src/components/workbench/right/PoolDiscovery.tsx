"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, RefreshCw } from "lucide-react";
import { CoinIcon } from "@/components/ui/CoinIcon";
import { formatUsdCompact } from "@/lib/format";
import { useLanguage } from "@/lib/i18n";
import { MARKET } from "@/lib/market-risk/policy";
import { poolTurnover } from "@/lib/order-size-comparison";
import { discoveryPools, type PoolView } from "@/lib/pool-discovery";
import type { SolanaPool } from "@/lib/types";
import { poolPresetOptions } from "../pool-presets";

export function PoolDiscovery({ activeAddress, onSelect }: {
  activeAddress: string;
  onSelect: (pool: SolanaPool) => void;
}) {
  const { t } = useLanguage();
  const query = useQuery({ ...poolPresetOptions("meme"), refetchInterval: 65_000 });
  const [view, setView] = useState<PoolView>("trending");
  const snapshot = query.data?.isSnapshot;
  const selected = snapshot ? "trending" : view;
  const rows = discoveryPools(query.isError ? [] : query.data?.pools ?? [], activeAddress, selected);
  const turnoverView = selected === "turnover";
  const source = query.data?.source === "coingecko-pro" ? "CoinGecko Pro"
    : query.data?.source === "geckoterminal-public" ? "GeckoTerminal" : null;
  const time = query.data?.observedAt
    ? new Date(query.data.observedAt).toLocaleTimeString([], { hour12: false })
    : null;
  return (
    <section data-testid="pool-discovery" className="@container w-full border-b border-border pb-2.5">
      <div className="mb-1 flex items-center justify-between gap-1">
        <h2 className="text-sm font-semibold text-zinc-100">{t("Pool đang thịnh hành", "Trending pools")}</h2>
        <button type="button" disabled={query.isFetching} onClick={() => void query.refetch()}
          aria-label={t("Tải lại các pool", "Refresh pools")}
          className="rounded p-1.5 text-zinc-400 transition hover:bg-surface-2 hover:text-zinc-100">
          <RefreshCw className={`size-3.5 ${query.isFetching ? "animate-spin" : ""}`} />
        </button>
      </div>
      <div className="mb-1.5 flex flex-wrap gap-1" data-testid="pool-filters">
        {(["trending", "rising", "fading", "turnover"] as const).map(option => (
          <button type="button" key={option} aria-pressed={selected === option}
            disabled={snapshot && option !== "trending"} onClick={() => setView(option)}
            className="rounded px-2 py-1 text-[11px] font-medium text-zinc-400 hover:text-white aria-pressed:bg-accent/15 aria-pressed:text-accent disabled:opacity-40">
            {{ trending: t("Xu hướng", "Trending"), rising: t("KL tăng", "Rising"), fading: t("KL giảm", "Fading"),
              turnover: t("KL/TK", "Vol/Liq") }[option]}
          </button>
        ))}
      </div>
      {rows.length ? (
        <>
          <p className="mb-2 text-[11.5px] leading-snug text-zinc-400">
            {turnoverView ? t("Khối lượng 24h / thanh khoản pool.", "24h volume divided by pool liquidity.")
              : t("KL 1h so với trung bình mỗi giờ của 5 giờ trước.", "1h volume vs. the hourly average of the prior 5h.")}
          </p>
          <div className="grid grid-cols-[minmax(0,1fr)_25%_22%_14px] @min-[340px]:grid-cols-[minmax(0,1fr)_18%_18%_16%_14px] items-center gap-x-2 text-right text-[11px] text-zinc-400 tabular-nums">
            <span className="text-left">{t("Cặp", "Pair")}</span>
            <span>{t("Thanh khoản", "Liquidity")}</span>
            <span className="hidden @min-[340px]:inline">{t("KL 24h", "Vol 24h")}</span>
            <span>{turnoverView ? t("KL/TK", "Vol/Liq") : t("Δ KL 1h", "Δ Vol 1h")}</span>
            <span />
            {rows.map(pool => {
              const turnover = poolTurnover(pool.volume24hUsd, pool.reserveUsd);
              const change = snapshot ? null : pool.activity1hPct;
              const tone = change != null && change <= -MARKET.changePct ? "text-amber-300" : "text-zinc-300";
              return (
                <button key={pool.address} type="button" data-testid="explore-pool"
                  title={`${pool.name} · ${pool.dexName} · ${pool.address}`}
                  onClick={() => onSelect(pool)}
                  className="group col-span-full grid grid-cols-subgrid items-center rounded-[var(--radius-control)] py-1.5 text-right text-xs font-medium text-zinc-200 transition hover:bg-surface-2">
                  <span className="flex min-w-0 items-center gap-2 text-left">
                    <CoinIcon symbol={pool.baseSymbol} mint={pool.baseMint} imageUrl={pool.baseImageUrl} size={24} />
                    <span className="min-w-0">
                      <span className="block truncate font-semibold text-zinc-100">{pool.baseSymbol}<span className="font-normal text-zinc-400">/{pool.quoteSymbol}</span></span>
                      <span className="block truncate text-[11px] font-normal text-zinc-400">{pool.dexName}</span>
                    </span>
                  </span>
                  <span>{formatUsdCompact(pool.reserveUsd)}</span>
                  <span className="hidden text-zinc-300 @min-[340px]:inline">{formatUsdCompact(pool.volume24hUsd)}</span>
                  <span className={turnoverView ? "text-zinc-400" : tone}>
                    {turnoverView
                      ? turnover !== null ? turnover.toLocaleString("en-US", { maximumSignificantDigits: 3 }) + "×" : "—"
                      : change == null ? "—" : change.toLocaleString("en-US", { signDisplay: "exceptZero", maximumFractionDigits: 1, notation: "compact" }) + "%"}
                  </span>
                  <ArrowUpRight className="size-3.5 text-zinc-500 group-hover:text-accent" />
                </button>
              );
            })}
          </div>
          <p className={`mt-1.5 text-[11px] ${snapshot ? "text-amber-300" : "text-zinc-400"}`}>
            {source && `${source} · `}
            {snapshot ? t("Bản lưu", "Snapshot") : t("Lấy lúc", "As of")} {time}
          </p>
        </>
      ) : (
        <p role="status" className="py-2 text-xs text-zinc-400">
          {query.isFetching ? t("Đang tải pool…", "Loading pools…") : t("Chưa có pool phù hợp. Thử tải lại.", "No pools available. Try refreshing.")}
        </p>
      )}
    </section>
  );
}
