"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { ChevronDown, PieChart, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { formatSignedUsd } from "@/lib/format";
import { useLanguage } from "@/lib/i18n";
import { useLiveMintPrices } from "@/lib/live-tick-hub";
import { computePaperPortfolioStats } from "@/lib/paper-wallet";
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

  const heldEntries = useMemo(
    () =>
      Object.values(paperWallet.positions).map((pos) => ({
        mint: pos.mint,
        poolAddress: pos.poolAddress,
      })),
    [paperWallet.positions]
  );
  const liveTickPrices = useLiveMintPrices(heldEntries);

  const livePricesByMint = useMemo(() => {
    const map: Record<string, number> = {};
    for (const p of pools) {
      if (p.baseMint && Number.isFinite(p.priceUsd) && p.priceUsd > 0 && !map[p.baseMint]) {
        map[p.baseMint] = p.priceUsd;
      }
    }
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
  const hasVisiblePnl = Math.abs(stats.totalPnlUsd) >= 0.005;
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
              `Đã bật chế độ Demo (${equityLabel})`,
              `Demo Mode enabled (${equityLabel})`
            )
          );
        }}
        title={t(
          "Bật chế độ Demo với $1,000 USDC cấp sẵn",
          "Switch to Demo Mode with $1,000 virtual USDC"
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
          <span className="font-semibold text-accent">Demo</span>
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
          className="z-[110] mt-1.5 w-[276px] overflow-hidden rounded-[var(--radius-panel)] border border-border bg-surface-2 p-3 text-xs shadow-2xl outline-none"
        >
          <div className="flex items-center justify-between gap-2 border-b border-border pb-2">
            <div className="flex items-center gap-1.5 font-semibold text-zinc-100">
              <span className="h-2 w-2 rounded-full bg-up" aria-hidden="true" />
              <span>{t("Chế độ Demo", "Demo Mode")}</span>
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
            <div className="mt-2.5 flex items-center justify-between rounded-[var(--radius-control)] border border-border bg-surface-1 px-2.5 py-2">
              <span className="text-[11px] text-zinc-400">
                {t("USDC khả dụng", "Available USDC")}
              </span>
              <span className="font-mono text-xs font-semibold tabular-nums text-zinc-100">
                {formatUsdClean(stats.usdcBalance)}
              </span>
            </div>
          ) : (
            <>
              <div className="mt-2.5 grid grid-cols-2 gap-1.5 font-mono text-[11px] tabular-nums">
                <div className="rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 py-1.5">
                  <div className="font-sans text-[11px] text-zinc-400">
                    {t("Tổng tài sản", "Total Equity")}
                  </div>
                  <div className="mt-0.5 text-xs font-semibold text-zinc-100">
                    {equityLabel}
                  </div>
                </div>
                <div className="rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 py-1.5">
                  <div className="font-sans text-[11px] text-zinc-400">
                    {t("USDC khả dụng", "Available USDC")}
                  </div>
                  <div className="mt-0.5 text-xs font-semibold text-zinc-100">
                    {formatUsdClean(stats.usdcBalance)}
                  </div>
                </div>
              </div>

              <div className="mt-2 space-y-1">
                {topPositions.map((pos) => (
                  <div
                    key={pos.mint}
                    className="flex items-center justify-between gap-2 rounded-[var(--radius-control)] bg-surface-1 px-2 py-1.5 font-mono text-[11px] tabular-nums"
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
                `${stats.positions.length} vị thế · ${paperWallet.trades.length} lệnh đã khớp`,
                `${stats.positions.length} ${stats.positions.length === 1 ? "position" : "positions"} · ${paperWallet.trades.length} ${paperWallet.trades.length === 1 ? "filled order" : "filled orders"}`
              )}
            </div>
          )}

          {onOpenPortfolioTab && (
            <button
              type="button"
              data-testid="topbar-open-portfolio-btn"
              onClick={() => {
                setOpen(false);
                onOpenPortfolioTab();
              }}
              className="mt-3 inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-[var(--radius-control)] bg-accent-solid px-2.5 text-xs font-semibold text-white transition hover:brightness-110"
            >
              <PieChart className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t("Mở tab Danh mục", "Open Portfolio Tab")}</span>
            </button>
          )}

          <button
            type="button"
            data-testid="topbar-demo-reset"
            onClick={() => {
              resetPaperWalletState();
              toast.success(
                t("Đã đặt lại số dư Demo về $1,000", "Demo balance reset to $1,000")
              );
            }}
            className="mt-1.5 inline-flex h-7 w-full items-center justify-center gap-1.5 rounded-[var(--radius-control)] border border-border/80 bg-transparent px-2 text-[11px] font-medium text-zinc-300 transition hover:border-border-focus hover:bg-surface-3 hover:text-zinc-100"
          >
            <RotateCcw className="h-3 w-3" aria-hidden="true" />
            <span>{t("Đặt lại $1K", "Reset $1K")}</span>
          </button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
