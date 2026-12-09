"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { ArrowRight, ChevronDown, PieChart, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { formatSignedUsd } from "@/lib/format";
import { useLanguage } from "@/lib/i18n";
import { useLiveMintPrices } from "@/lib/live-tick-hub";
import {
  buildSafePoolPricesByMint,
  computePaperPortfolioStats,
  sanitizePositionPoolAddress,
} from "@/lib/paper-wallet";
import { useWorkbenchStore } from "@/store/workbenchStore";

export interface DemoAccountButtonProps {
  onOpenPortfolioTab?: () => void;
}

function formatCompactQty(amount: number): string {
  if (!Number.isFinite(amount)) return "0";
  const abs = Math.abs(amount);
  const maxFrac = abs >= 100 ? 2 : abs >= 0.01 ? 4 : 6;
  return amount.toLocaleString("en-US", { maximumFractionDigits: maxFrac });
}

function formatUsdClean(value: number): string {
  const isWhole = Math.abs(value - Math.round(value)) < 0.005;
  return `$${value.toLocaleString("en-US", {
    minimumFractionDigits: isWhole ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

export function DemoAccountButton({
  onOpenPortfolioTab,
}: DemoAccountButtonProps) {
  const { t } = useLanguage();
  const tradingMode = useWorkbenchStore((s) => s.tradingMode);
  const setTradingMode = useWorkbenchStore((s) => s.setTradingMode);
  const paperWallet = useWorkbenchStore((s) => s.paperWallet);
  const resetPaperWalletState = useWorkbenchStore((s) => s.resetPaperWalletState);
  const pools = useWorkbenchStore((s) => s.pools);

  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);

  const poolsByAddress = useMemo(
    () => new Map(pools.map((p) => [p.address, p])),
    [pools]
  );

  const heldEntries = useMemo(
    () =>
      Object.values(paperWallet.positions).map((pos) => ({
        mint: pos.mint,
        poolAddress: sanitizePositionPoolAddress(
          pos.mint,
          pos.poolAddress,
          poolsByAddress
        ),
      })),
    [paperWallet.positions, poolsByAddress]
  );
  const liveTickPrices = useLiveMintPrices(heldEntries);

  const livePricesByMint = useMemo(() => {
    const map = buildSafePoolPricesByMint(pools);
    for (const [mint, price] of Object.entries(liveTickPrices)) {
      if (Number.isFinite(price) && price > 0) {
        map[mint] = price;
      }
    }
    return map;
  }, [pools, liveTickPrices]);

  const stats = useMemo(
    () => computePaperPortfolioStats(paperWallet, livePricesByMint),
    [paperWallet, livePricesByMint]
  );

  // Capture-phase outside pointerdown dismissal guard (works over Dockview)
  useEffect(() => {
    if (!open) return;
    const handleCapturePointerDown = (e: PointerEvent) => {
      const target = e.target;
      if (!(target instanceof Node)) return;
      if (triggerRef.current?.contains(target)) return;
      if (contentRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", handleCapturePointerDown, true);
    return () => {
      document.removeEventListener("pointerdown", handleCapturePointerDown, true);
    };
  }, [open]);

  const isDemo = tradingMode === "demo";
  const equityLabel = formatUsdClean(stats.totalEquityUsd);
  const hasVisiblePnl = Math.abs(stats.totalPnlUsd) >= 0.01;
  const topPositions = useMemo(
    () =>
      [...stats.positions]
        .sort((a, b) => b.marketValueUsd - a.marketValueUsd)
        .slice(0, 4),
    [stats.positions]
  );

  if (!isDemo) {
    return (
      <button
        type="button"
        data-testid="topbar-demo-toggle"
        onClick={() => {
          setTradingMode("demo");
          toast.success(
            t(
              `Đã bật Demo (${equityLabel})`,
              `Demo enabled (${equityLabel})`
            )
          );
        }}
        title={t(
          "Bật tài khoản Demo với $1,000 USDC",
          "Switch to Demo account with $1,000 virtual USDC"
        )}
        className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-[var(--radius-control)] border border-border bg-surface-0 px-2.5 text-[11.5px] font-medium text-zinc-300 transition hover:border-border-focus hover:bg-surface-3 hover:text-white"
      >
        <span className="h-1.5 w-1.5 rounded-full bg-zinc-500" aria-hidden="true" />
        <span>Demo</span>
      </button>
    );
  }

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          ref={triggerRef}
          type="button"
          data-testid="topbar-demo-toggle"
          aria-expanded={open}
          aria-haspopup="dialog"
          className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-[var(--radius-control)] border border-border bg-surface-0 px-2.5 text-[11.5px] font-medium text-zinc-100 transition hover:border-border-focus hover:bg-surface-3"
        >
          <span className="h-1.5 w-1.5 rounded-full bg-up" aria-hidden="true" />
          <span className="font-semibold text-zinc-200">Demo</span>
          <span className="font-mono text-[11px] font-semibold tabular-nums text-zinc-100">
            {equityLabel}
          </span>
          <ChevronDown className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
        </button>
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Content
          ref={contentRef}
          side="bottom"
          align="end"
          sideOffset={8}
          collisionPadding={12}
          onEscapeKeyDown={() => {
            setOpen(false);
            triggerRef.current?.focus();
          }}
          className="z-[110] mt-1.5 w-[268px] overflow-hidden rounded-[var(--radius-panel)] border border-border bg-surface-2 p-3 text-xs shadow-2xl outline-none"
        >
          <div className="flex items-center justify-between gap-2 border-b border-border pb-2">
            <div className="flex items-center gap-1.5 font-semibold text-zinc-100">
              <span className="h-1.5 w-1.5 rounded-full bg-up" aria-hidden="true" />
              <span>Demo</span>
            </div>
            {hasVisiblePnl && (
              <span
                className={`font-mono text-[11px] font-semibold tabular-nums ${
                  stats.totalPnlUsd > 0 ? "text-up" : "text-down"
                }`}
              >
                {t("Lãi/Lỗ", "PnL")} {formatSignedUsd(stats.totalPnlUsd)}
              </span>
            )}
          </div>

          {topPositions.length === 0 ? (
            <div className="flex items-center justify-between border-b border-border py-2.5">
              <span className="text-[11px] text-zinc-400">
                {t("USDC khả dụng", "Available USDC")}
              </span>
              <span className="font-mono text-xs font-semibold tabular-nums text-zinc-100">
                {formatUsdClean(stats.usdcBalance)}
              </span>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 divide-x divide-border border-b border-border py-2.5 font-mono text-[11px] tabular-nums">
                <div className="pr-2.5">
                  <div className="font-sans text-[11px] text-zinc-400">
                    {t("Tổng tài sản", "Total Equity")}
                  </div>
                  <div className="mt-0.5 text-xs font-semibold text-zinc-100">
                    {equityLabel}
                  </div>
                </div>
                <div className="pl-2.5">
                  <div className="font-sans text-[11px] text-zinc-400">
                    {t("USDC khả dụng", "Available USDC")}
                  </div>
                  <div className="mt-0.5 text-xs font-semibold text-zinc-100">
                    {formatUsdClean(stats.usdcBalance)}
                  </div>
                </div>
              </div>

              <div className="divide-y divide-border/70 border-b border-border">
                {topPositions.map((pos) => (
                  <div
                    key={pos.mint}
                    className="flex items-center justify-between gap-2 py-1.5 font-mono text-[11px] tabular-nums"
                  >
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="font-semibold text-zinc-100">
                        {pos.symbol}
                      </span>
                      <span className="truncate text-zinc-400">
                        · {formatCompactQty(pos.amount)}
                      </span>
                    </div>
                    <span className="shrink-0 font-semibold text-zinc-100">
                      {formatUsdClean(pos.marketValueUsd)}
                    </span>
                  </div>
                ))}
              </div>
            </>
          )}

          {paperWallet.trades.length > 0 && (
            <div className="mt-2 text-[11px] text-zinc-400">
              {t(
                `${stats.positions.length} vị thế · ${paperWallet.trades.length} lệnh`,
                `${stats.positions.length} ${stats.positions.length === 1 ? "position" : "positions"} · ${paperWallet.trades.length} ${paperWallet.trades.length === 1 ? "order" : "orders"}`
              )}
            </div>
          )}

          <div className="mt-3 flex items-center gap-1.5">
            {onOpenPortfolioTab && (
              <button
                type="button"
                data-testid="topbar-open-portfolio-btn"
                onClick={() => {
                  setOpen(false);
                  onOpenPortfolioTab();
                }}
                className="inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-[var(--radius-control)] bg-[#f4f4f5] px-2.5 text-xs font-semibold text-[#09090b] transition hover:bg-[#ffffff]"
              >
                <PieChart className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t("Danh mục", "Portfolio")}</span>
                <ArrowRight className="h-3 w-3" aria-hidden="true" />
              </button>
            )}

            <button
              type="button"
              data-testid="topbar-demo-reset"
              onClick={() => {
                resetPaperWalletState();
                toast.success(
                  t("Đã đặt lại Demo về $1,000", "Demo reset to $1,000")
                );
              }}
              className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2.5 text-[11.5px] font-medium text-zinc-300 transition hover:border-border-focus hover:bg-surface-3 hover:text-zinc-100 ${
                onOpenPortfolioTab ? "shrink-0" : "w-full"
              }`}
            >
              <RotateCcw className="h-3 w-3" aria-hidden="true" />
              <span>{t("Đặt lại $1K", "Reset $1K")}</span>
            </button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
