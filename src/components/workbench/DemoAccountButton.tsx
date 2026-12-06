"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { ChevronDown, PieChart, RotateCcw, Wallet } from "lucide-react";
import { toast } from "sonner";
import { formatSignedUsd } from "@/lib/format";
import { useLanguage } from "@/lib/i18n";
import { useLiveMintPrices } from "@/lib/live-tick-hub";
import { computePaperPortfolioStats } from "@/lib/paper-wallet";
import { useWorkbenchStore } from "@/store/workbenchStore";

export interface DemoAccountButtonProps {
  hasConnectedWallet: boolean;
  onSwitchToLiveWallet: () => void;
  onOpenPortfolioTab?: () => void;
}

export function DemoAccountButton({
  hasConnectedWallet,
  onSwitchToLiveWallet,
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
  const isWholeEquity =
    Math.abs(stats.totalEquityUsd - Math.round(stats.totalEquityUsd)) < 0.005;
  const equityLabel = `$${stats.totalEquityUsd.toLocaleString("en-US", {
    minimumFractionDigits: isWholeEquity ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;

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
          sideOffset={6}
          collisionPadding={12}
          onEscapeKeyDown={() => {
            setOpen(false);
            triggerRef.current?.focus();
          }}
          className="z-[110] w-[272px] overflow-hidden rounded-[var(--radius-panel)] border border-border bg-surface-2 p-3 text-xs shadow-2xl outline-none"
        >
          <div className="flex items-center justify-between gap-2 border-b border-border pb-2">
            <div className="flex items-center gap-1.5 font-semibold text-zinc-100">
              <span className="h-2 w-2 rounded-full bg-up" aria-hidden="true" />
              <span>{t("Chế độ Demo", "Demo Mode")}</span>
            </div>
            <span
              className={`font-mono text-[11px] font-semibold tabular-nums ${
                stats.totalPnlUsd > 0
                  ? "text-up"
                  : stats.totalPnlUsd < 0
                    ? "text-down"
                    : "text-zinc-400"
              }`}
            >
              PnL {formatSignedUsd(stats.totalPnlUsd)}
            </span>
          </div>

          <div className="mt-2.5 grid grid-cols-2 gap-1.5 font-mono text-[11px] tabular-nums">
            <div className="rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 py-1.5">
              <div className="font-sans text-[11px] text-zinc-500">
                {t("Tổng vốn", "Equity")}
              </div>
              <div className="mt-0.5 text-xs font-semibold text-zinc-100">
                {equityLabel}
              </div>
            </div>
            <div className="rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 py-1.5">
              <div className="font-sans text-[11px] text-zinc-500">
                {t("USDC khả dụng", "Available USDC")}
              </div>
              <div className="mt-0.5 text-xs font-semibold text-zinc-100">
                ${stats.usdcBalance.toLocaleString("en-US", {
                  minimumFractionDigits:
                    Math.abs(stats.usdcBalance - Math.round(stats.usdcBalance)) < 0.005
                      ? 0
                      : 2,
                  maximumFractionDigits: 2,
                })}
              </div>
            </div>
          </div>

          <div className="mt-2 flex items-center justify-between text-[11px] text-zinc-400">
            <span>
              {t(
                `${stats.positions.length} vị thế · ${paperWallet.trades.length} lệnh`,
                `${stats.positions.length} ${stats.positions.length === 1 ? "position" : "positions"} · ${paperWallet.trades.length} ${paperWallet.trades.length === 1 ? "order" : "orders"}`
              )}
            </span>
            <span className="font-mono text-zinc-500">
              {t("Số dư ảo", "Virtual funds")}
            </span>
          </div>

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

          <div className="mt-2 grid grid-cols-2 gap-1.5">
            <button
              type="button"
              data-testid="topbar-demo-reset"
              onClick={() => {
                resetPaperWalletState();
                toast.success(
                  t("Đã đặt lại số dư Demo về $1,000", "Demo balance reset to $1,000")
                );
              }}
              className="inline-flex h-8 items-center justify-center gap-1.5 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 text-[11px] font-medium text-zinc-200 transition hover:border-border-focus hover:bg-surface-3 hover:text-white"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t("Đặt lại $1K", "Reset $1K")}</span>
            </button>

            <button
              type="button"
              data-testid="topbar-switch-live"
              onClick={() => {
                setOpen(false);
                if (hasConnectedWallet) {
                  setTradingMode("real");
                } else {
                  onSwitchToLiveWallet();
                }
              }}
              className="inline-flex h-8 items-center justify-center gap-1.5 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 text-[11px] font-medium text-zinc-200 transition hover:border-border-focus hover:bg-surface-3 hover:text-white"
            >
              <Wallet className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              <span>{t("Ví thật", "Live Wallet")}</span>
            </button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
