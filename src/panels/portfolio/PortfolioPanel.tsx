"use client";

import { useMemo, useState } from "react";
import {
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
} from "recharts";
import {
  ArrowUpRight,
  BarChart2,
  Download,
  ExternalLink,
  Loader2,
  PieChart as PieChartIcon,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Wallet,
  Workflow,
  X,
} from "lucide-react";
import { toast } from "sonner";
import {
  formatSignedPct,
  formatSignedUsd,
  formatTokenPrice,
  formatUsdCompact,
} from "@/lib/format";
import { useLanguage } from "@/lib/i18n";
import { useLiveMintPrices } from "@/lib/live-tick-hub";
import {
  INITIAL_PAPER_USDC,
  executePaperSell,
  rawAmountToUi,
  type PaperTradeRecord,
} from "@/lib/paper-wallet";
import { KNOWN_MINT_DECIMALS } from "@/lib/solana-onchain";
import { uiAmountToRawString } from "@/lib/swap-utils";
import {
  PORTFOLIO_SOL_MINT,
  PORTFOLIO_USDC_MINT,
  buildDemoPortfolioAnalytics,
  buildLivePortfolioAnalytics,
  type PortfolioAssetGroup,
  type PortfolioPositionRow,
} from "@/lib/portfolio-analytics";
import {
  buildWalletSurgeryPrompt,
  shortenSolanaAddress,
  type SolanaWalletPortfolio,
} from "@/lib/solana-wallet-client";
import { computeStrategyRunLiveStatus } from "@/lib/strategy-runs";
import type { SolanaPool } from "@/lib/types";
import { useWorkbenchStore, type LiveTradeRecord } from "@/store/workbenchStore";

export interface PortfolioPanelProps {
  pools: SolanaPool[];
  walletAddress: string | null;
  walletName?: string | null;
  walletPortfolio: SolanaWalletPortfolio | null;
  onOpenWalletConnect: () => void;
  onOpenPoolChart: (poolAddress: string, symbol: string) => void;
  onRunAiPrompt: (prompt: string) => void;
}

function formatUsdExact(val: number): string {
  const abs = Math.abs(val);
  const whole = Math.abs(abs - Math.round(abs)) < 0.005;
  return `$${val.toLocaleString("en-US", {
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatQtyAdaptive(amount: number): string {
  if (!Number.isFinite(amount)) return "0";
  const abs = Math.abs(amount);
  const maxFrac =
    abs >= 100 ? 2 : abs >= 0.01 ? 4 : abs >= 0.0001 ? 6 : 8;
  return amount.toLocaleString("en-US", { maximumFractionDigits: maxFrac });
}

function formatPortfolioSignedPct(value: number): string {
  if (!Number.isFinite(value)) return "0.0%";
  const abs = Math.abs(value);
  if (abs < 0.005) return "0.0%";
  const sign = value > 0 ? "+" : "-";
  if (abs < 0.1) return `${sign}${abs.toFixed(2)}%`;
  return `${sign}${abs.toFixed(1)}%`;
}

function formatPositionPrice(val: number): string {
  if (!Number.isFinite(val) || val <= 0) return "—";
  return formatTokenPrice(val);
}

function formatOrderTime(iso: string, locale: "vi" | "en"): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleTimeString(locale === "vi" ? "vi-VN" : "en-US", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function groupLabel(group: PortfolioAssetGroup, isVi: boolean): string {
  if (group === "stable") return "Stablecoin";
  if (group === "rwa") return isVi ? "RWA (Vàng / Cổ phiếu)" : "RWA (Gold / Equities)";
  return "Crypto";
}

function groupShortTag(group: PortfolioAssetGroup): string {
  if (group === "stable") return "Stablecoin";
  if (group === "rwa") return "RWA";
  return "Crypto";
}

export function PortfolioPanel({
  pools,
  walletAddress,
  walletName,
  walletPortfolio,
  onOpenWalletConnect,
  onOpenPoolChart,
  onRunAiPrompt,
}: PortfolioPanelProps) {
  const { locale, t } = useLanguage();
  const isVi = locale === "vi";
  const tradingMode = useWorkbenchStore((s) => s.tradingMode);
  const paperWallet = useWorkbenchStore((s) => s.paperWallet);
  const liveTrades = useWorkbenchStore((s) => s.liveTrades);
  const strategyRuns = useWorkbenchStore((s) => s.strategyRuns);
  const graphNodes = useWorkbenchStore((s) => s.graph.nodes);
  const requestFocusNode = useWorkbenchStore((s) => s.requestFocusNode);
  const closeStrategyRun = useWorkbenchStore((s) => s.closeStrategyRun);
  const removeStrategyRun = useWorkbenchStore((s) => s.removeStrategyRun);
  const setPaperWallet = useWorkbenchStore((s) => s.setPaperWallet);
  const resetPaperWalletState = useWorkbenchStore((s) => s.resetPaperWalletState);

  const [manualSourceOverride, setManualSourceOverride] = useState<{
    mode: "demo" | "live";
    forTradingMode: "demo" | "real";
    hasWallet: boolean;
  } | null>(null);
  const [sellingMint, setSellingMint] = useState<string | null>(null);
  const [expandedTradeId, setExpandedTradeId] = useState<string | null>(null);

  // Derive Portfolio source directly from global Topbar mode & wallet state, with manual tab toggle override
  const hasWalletPortfolio = Boolean(walletPortfolio);
  const sourceMode: "demo" | "live" =
    manualSourceOverride &&
    manualSourceOverride.forTradingMode === tradingMode &&
    manualSourceOverride.hasWallet === hasWalletPortfolio
      ? manualSourceOverride.mode
      : tradingMode === "real" && hasWalletPortfolio
        ? "live"
        : "demo";
  const setSourceMode = (mode: "demo" | "live") => {
    setManualSourceOverride({
      mode,
      forTradingMode: tradingMode,
      hasWallet: hasWalletPortfolio,
    });
  };

  const filteredLiveTrades = useMemo(() => {
    if (!walletAddress) return liveTrades;
    // Strictly scope live trade history to the active wallet address (never leak another wallet's swaps)
    return liveTrades.filter((tr) => tr.walletAddress === walletAddress);
  }, [liveTrades, walletAddress]);

  const filteredStrategyRuns = useMemo(() => {
    const targetMode = sourceMode === "live" ? "real" : "demo";
    return strategyRuns.filter((r) => r.tradingMode === targetMode);
  }, [strategyRuns, sourceMode]);

  const handleExportLiveOrdersCsv = () => {
    if (filteredLiveTrades.length === 0) return;
    const header = [
      "Timestamp",
      "Wallet",
      "Side",
      "InAmount",
      "InSymbol",
      "OutAmount",
      "OutSymbol",
      "NotionalUSD",
      "PriceImpactPct",
      "Route",
      "ConfirmationStatus",
      "Slot",
      "ComputeUnits",
      "Signature",
    ];
    const rows = filteredLiveTrades.map((tr) => [
      tr.timestamp,
      tr.walletAddress,
      tr.side.toUpperCase(),
      String(tr.inAmountUi),
      tr.inSymbol,
      String(tr.outAmountUi),
      tr.outSymbol,
      tr.notionalUsd.toFixed(2),
      tr.priceImpactPct.toFixed(4),
      `"${(tr.routeLabels.join(" -> ") || "Jupiter Direct").replace(/"/g, '""')}"`,
      tr.confirmationStatus,
      tr.mainnetSlot !== null ? String(tr.mainnetSlot) : "",
      tr.unitsConsumed !== null ? String(tr.unitsConsumed) : "",
      tr.signature,
    ]);
    const csv = [header.join(","), ...rows.map((r) => r.join(","))].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `daneon-live-orders-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    toast.success(
      t("Đã xuất lịch sử lệnh ví thật ra tệp CSV", "Exported live order history to CSV")
    );
  };

  const handleExportOrdersCsv = () => {
    if (paperWallet.trades.length === 0) return;
    const header = [
      "Timestamp",
      "Side",
      "InAmount",
      "InSymbol",
      "OutAmount",
      "OutSymbol",
      "NotionalUSD",
      "RealizedPnLUSD",
      "PriceImpactPct",
      "Route",
      "SimulatedSlot",
      "ComputeUnits",
    ];
    const rows = paperWallet.trades.map((tr) => [
      tr.timestamp,
      tr.side.toUpperCase(),
      String(tr.inAmountUi),
      tr.inSymbol,
      String(tr.outAmountUi),
      tr.outSymbol,
      tr.notionalUsd.toFixed(2),
      typeof tr.realizedPnlUsd === "number" ? tr.realizedPnlUsd.toFixed(2) : "",
      tr.priceImpactPct.toFixed(4),
      `"${(tr.routeLabels.join(" -> ") || "Jupiter Direct").replace(/"/g, '""')}"`,
      tr.mainnetSlot !== null ? String(tr.mainnetSlot) : "",
      tr.unitsConsumed !== null ? String(tr.unitsConsumed) : "",
    ]);
    const csv = [header.join(","), ...rows.map((r) => r.join(","))].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `daneon-demo-orders-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    toast.success(
      t("Đã xuất lịch sử lệnh ra tệp CSV", "Exported order history to CSV")
    );
  };

  const poolsByAddress = useMemo(
    () => new Map(pools.map((p) => [p.address, p])),
    [pools]
  );

  const poolAddressByMint = useMemo(() => {
    const map: Record<string, string> = {};
    for (const p of pools) {
      if (p.baseMint && p.address && !map[p.baseMint]) {
        map[p.baseMint] = p.address;
      }
    }
    return map;
  }, [pools]);

  // Subscribe to live-tick-hub for ALL held tokens (Demo + Live) & tracked strategy reference pools so prices & PnL tick live!
  const liveEntries = useMemo(() => {
    const seen = new Set<string>();
    const list: Array<{ mint: string; poolAddress?: string }> = [];
    for (const pos of Object.values(paperWallet.positions)) {
      if (pos.mint && !seen.has(pos.mint)) {
        seen.add(pos.mint);
        list.push({
          mint: pos.mint,
          poolAddress: pos.poolAddress || poolAddressByMint[pos.mint],
        });
      }
    }
    for (const h of walletPortfolio?.holdings ?? []) {
      if (h.mint && h.mint !== PORTFOLIO_USDC_MINT && !seen.has(h.mint)) {
        const matchedPool = poolAddressByMint[h.mint];
        if (matchedPool) {
          seen.add(h.mint);
          list.push({ mint: h.mint, poolAddress: matchedPool });
        }
      }
    }
    for (const run of filteredStrategyRuns) {
      const refPool = run.poolAddress ? poolsByAddress.get(run.poolAddress) : undefined;
      const trackMint = refPool?.baseMint || run.baseMint;
      if (trackMint && trackMint !== PORTFOLIO_USDC_MINT && !seen.has(trackMint)) {
        seen.add(trackMint);
        list.push({
          mint: trackMint,
          poolAddress: refPool?.address || run.poolAddress || poolAddressByMint[trackMint],
        });
      }
    }
    return list;
  }, [
    paperWallet.positions,
    walletPortfolio?.holdings,
    filteredStrategyRuns,
    poolsByAddress,
    poolAddressByMint,
  ]);

  const liveTickPrices = useLiveMintPrices(liveEntries);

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

  const snapshot = useMemo(() => {
    if (sourceMode === "live") {
      return buildLivePortfolioAnalytics(
        walletPortfolio,
        livePricesByMint,
        poolAddressByMint
      );
    }
    return buildDemoPortfolioAnalytics(paperWallet, livePricesByMint);
  }, [sourceMode, walletPortfolio, paperWallet, livePricesByMint, poolAddressByMint]);

  const handleRunAiSurgery = () => {
    if (sourceMode === "live" && walletAddress) {
      const prompt = buildWalletSurgeryPrompt(
        walletAddress,
        walletName || shortenSolanaAddress(walletAddress),
        locale
      );
      onRunAiPrompt(prompt);
      return;
    }

    const breakdownText = snapshot.rows
      .slice(0, 5)
      .map((r) => `${r.symbol} ${r.weightPct.toFixed(1)}%`)
      .join(", ");
    const baselineLabel = formatUsdCompact(snapshot.baselineUsdc ?? INITIAL_PAPER_USDC);
    const prompt = isVi
      ? `Kiểm toán & tái cân bằng Ví Demo (${baselineLabel}): tổng tài sản ${formatUsdExact(snapshot.totalEquityUsd)} (${breakdownText}). Kiểm tra Token-2022, trượt giá thoát lệnh Jupiter và mô phỏng cú sập -30% cùng thanh trượt tái cân bằng Trước → Sau với Vàng PAXG + USDC.`
      : `Run Wallet Surgery on Demo Wallet (${baselineLabel}): total equity ${formatUsdExact(snapshot.totalEquityUsd)} (${breakdownText}). Audit Token-2022 flags, live Jupiter exit slippage, and simulate a -30% crash with Before → After PAXG Gold + USDC rebalance sliders.`;
    onRunAiPrompt(prompt);
  };

  const handleQuickDemoSell = async (row: PortfolioPositionRow) => {
    if (!row.canSellDemo || sellingMint) return;
    setSellingMint(row.mint);
    try {
      const knownDec = KNOWN_MINT_DECIMALS[row.mint];
      const decimals =
        knownDec !== undefined
          ? knownDec
          : Number.isInteger(row.decimals)
            ? row.decimals
            : 6;
      const amountRaw = uiAmountToRawString(row.amount, decimals);
      if (amountRaw === "0") {
        throw new Error(
          t("Số lượng vị thế quá nhỏ để bán", "Position quantity is too small to sell")
        );
      }

      const res = await fetch("/api/jupiter-simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          inputMint: row.mint,
          outputMint: PORTFOLIO_USDC_MINT,
          amountRaw,
          slippageBps: 50,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        outAmount?: string | null;
        priceImpactPct?: number | null;
        routeLabels?: string[];
        slot?: number | null;
        unitsConsumed?: number | null;
        errSummary?: string | null;
        simulationMode?: string;
        signerBalanceLimited?: boolean;
        error?: string;
      };

      if (!res.ok) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }

      // Accept strictly passing Mainnet simulations; only allow public-dry-run signer-balance fallback
      // on non-SOL/non-USDC altcoins when the read-only vault lacks that specific token ATA/balance.
      const accepted =
        Boolean(data.outAmount && /^\d+$/.test(data.outAmount) && Number(data.outAmount) > 0) &&
        (Boolean(data.ok) ||
          (row.mint !== PORTFOLIO_SOL_MINT &&
            row.mint !== PORTFOLIO_USDC_MINT &&
            data.simulationMode === "public-dry-run" &&
            data.signerBalanceLimited === true &&
            typeof data.slot === "number"));

      if (!accepted || !data.outAmount) {
        throw new Error(
          data.errSummary ||
            t(
              "Không xác nhận được tuyến bán qua Jupiter Mainnet",
              "Failed to verify Jupiter Mainnet sell route"
            )
        );
      }

      const usdcReceived = rawAmountToUi(data.outAmount, 6);
      const latestPaper = useWorkbenchStore.getState().paperWallet;
      const exec = executePaperSell(latestPaper, {
        mint: row.mint,
        symbol: row.symbol,
        tokenSold: row.amount,
        usdcReceived,
        priceImpactPct: typeof data.priceImpactPct === "number" ? data.priceImpactPct : 0,
        routeLabels: Array.isArray(data.routeLabels) ? data.routeLabels : [],
        mainnetSlot: typeof data.slot === "number" ? data.slot : null,
        unitsConsumed:
          typeof data.unitsConsumed === "number" ? data.unitsConsumed : null,
      });

      if (!exec.ok) {
        throw new Error(exec.error);
      }
      setPaperWallet(exec.state);
      const slotStr =
        typeof data.slot === "number"
          ? `Slot #${data.slot.toLocaleString("en-US")}`
          : "Mainnet";
      const pnlStr =
        typeof exec.trade.realizedPnlUsd === "number"
          ? ` · PnL ${formatSignedUsd(exec.trade.realizedPnlUsd)}`
          : "";
      toast.success(
        t(
          `Đã bán toàn bộ ${row.symbol} · +${formatUsdExact(exec.trade.outAmountUi)} USDC`,
          `Sold ${row.symbol} · +${formatUsdExact(exec.trade.outAmountUi)} USDC`
        ),
        { description: `${slotStr}${pnlStr}` }
      );
    } catch (err) {
      toast.error(
        t(`Bán ${row.symbol} thất bại`, `Failed to sell ${row.symbol}`),
        { description: err instanceof Error ? err.message : undefined }
      );
    } finally {
      setSellingMint(null);
    }
  };

  const handleResetDemo = () => {
    resetPaperWalletState();
    toast.success(
      t("Đã đặt lại Ví Demo về $1,000 USDC", "Demo Wallet reset to $1,000 USDC")
    );
  };

  const riskBadgeMeta =
    snapshot.riskLevel === "high"
      ? {
          label: t("Cao", "High"),
          tone: "text-down",
          pill: "border-down/35 bg-down/10 text-down",
        }
      : snapshot.riskLevel === "medium"
        ? {
            label: t("Trung bình", "Moderate"),
            tone: "text-amber-300",
            pill: "border-amber-400/35 bg-amber-400/10 text-amber-300",
          }
        : {
            label: t("Thấp", "Low"),
            tone: "text-up",
            pill: "border-up/35 bg-up/10 text-up",
          };

  const totalPctSum = useMemo(
    () =>
      Number(
        snapshot.rows.reduce((acc, r) => acc + r.weightPct, 0).toFixed(1)
      ),
    [snapshot.rows]
  );

  // Pure Crypto % (excludes RWA so "Crypto X% · RWA Y%" is crystal clear and non-overlapping)
  const pureCryptoSharePct = useMemo(
    () =>
      Number(
        (
          snapshot.groups.find((g) => g.group === "crypto")?.weightPct ?? 0
        ).toFixed(1)
      ),
    [snapshot.groups]
  );

  // Group long tail beyond top 5 into an explicit "Khác (N)" / "Others (N)" slice so Donut & Legend always total 100.0%
  const donutRows = useMemo(() => {
    if (snapshot.rows.length <= 5) return snapshot.rows;
    const head = snapshot.rows.slice(0, 5);
    const tail = snapshot.rows.slice(5);
    const tailVal = tail.reduce((acc, r) => acc + r.valueUsd, 0);
    const tailWeight = Number(
      tail.reduce((acc, r) => acc + r.weightPct, 0).toFixed(1)
    );
    return [
      ...head,
      {
        mint: "__others__",
        symbol: isVi ? `Khác (${tail.length})` : `Others (${tail.length})`,
        group: "crypto" as const,
        amount: tail.length,
        avgEntryPriceUsd: null,
        livePriceUsd: 0,
        valueUsd: tailVal,
        weightPct: tailWeight,
        unrealizedPnlUsd: null,
        unrealizedPnlPct: null,
        color: "#64748b",
        canSellDemo: false,
      },
    ];
  }, [snapshot.rows, isVi]);

  const displayedToken2022Count = useMemo(
    () => snapshot.rows.filter((r) => r.tokenProgram === "token-2022").length,
    [snapshot.rows]
  );

  const showLiveEmptyState = sourceMode === "live" && !walletPortfolio;

  return (
    <div
      data-testid="portfolio-panel"
      className="@container flex h-full min-h-0 w-full flex-col overflow-hidden bg-surface-1 text-zinc-100"
    >
      {/* Top Header Bar */}
      <div className="flex min-h-9 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-2/80 px-3 py-1">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-border bg-surface-3 text-accent">
            <PieChartIcon className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
          <h2 className="truncate text-sm font-semibold tracking-tight text-zinc-100">
            {t("Danh mục tài sản", "Portfolio")}
          </h2>

          {/* Demo vs Live Wallet Segmented Switcher */}
          <div
            role="tablist"
            aria-label={t("Chọn nguồn ví", "Select wallet source")}
            className="inline-flex items-center rounded-[var(--radius-control)] border border-border bg-surface-0 p-0.5 text-[11px]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={sourceMode === "demo"}
              data-testid="portfolio-mode-demo"
              onClick={() => setSourceMode("demo")}
              className={`rounded-[calc(var(--radius-control)-2px)] px-2 py-0.5 font-medium transition-colors ${
                sourceMode === "demo"
                  ? "bg-surface-3 text-accent"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              {t(
                `Ví Demo (${formatUsdCompact(paperWallet.depositedUsdc ?? 1_000)})`,
                `Demo (${formatUsdCompact(paperWallet.depositedUsdc ?? 1_000)})`
              )}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={sourceMode === "live"}
              data-testid="portfolio-mode-live"
              onClick={() => setSourceMode("live")}
              className={`inline-flex items-center gap-1 rounded-[calc(var(--radius-control)-2px)] px-2 py-0.5 font-medium transition-colors ${
                sourceMode === "live"
                  ? "bg-surface-3 text-accent"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <span>{t("Ví thật", "Live Wallet")}</span>
              {walletAddress && (
                <span className="hidden font-mono text-[10px] text-zinc-400 @lg:inline">
                  · {shortenSolanaAddress(walletAddress)}
                </span>
              )}
            </button>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {sourceMode === "demo" && (
            <button
              type="button"
              data-testid="portfolio-demo-reset-btn"
              onClick={handleResetDemo}
              title={t("Đặt lại số dư Demo về $1,000", "Reset Demo balance to $1,000")}
              className="inline-flex h-7 items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 text-[11px] font-medium text-zinc-300 transition-colors hover:border-border-focus hover:bg-surface-3 hover:text-zinc-100"
            >
              <RotateCcw className="h-3 w-3" aria-hidden="true" />
              <span className="hidden @md:inline">{t("Đặt lại", "Reset")}</span>
            </button>
          )}
          <button
            type="button"
            data-testid="portfolio-ai-surgery-btn"
            disabled={showLiveEmptyState}
            onClick={handleRunAiSurgery}
            className="inline-flex h-7 items-center gap-1.5 rounded-[var(--radius-control)] bg-accent-solid px-2.5 text-[11px] font-semibold text-white transition-colors hover:brightness-110 disabled:opacity-45"
          >
            <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="hidden @2xl:inline">
              {t(
                "Kiểm toán & Tái cân bằng danh mục bằng AI",
                "AI Portfolio Audit & Rebalance"
              )}
            </span>
            <span className="@2xl:hidden">
              {t("Kiểm toán AI", "AI Audit")}
            </span>
          </button>
        </div>
      </div>

      {/* Main Scrollable Body */}
      <div className="daneon-scroll min-h-0 flex-1 overflow-y-auto px-3 pt-3 pb-10">
        {showLiveEmptyState ? (
          <div className="flex h-full min-h-[280px] flex-col items-center justify-center gap-3 rounded-[var(--radius-panel)] border border-border bg-surface-0 p-6 text-center">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-accent/30 bg-accent/10 text-accent">
              <Wallet className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="max-w-sm space-y-1">
              <h3 className="text-sm font-semibold text-zinc-100">
                {t("Chưa kết nối ví Solana thật", "No Live Solana Wallet Connected")}
              </h3>
              <p className="text-xs leading-relaxed text-zinc-400">
                {t(
                  "Kết nối Phantom / Solflare hoặc chọn ví chỉ xem (như toly.sol) để xem phân bổ tài sản on-chain và chạy kiểm toán rủi ro bằng AI.",
                  "Connect Phantom / Solflare or inspect a watch-only mainnet address (like toly.sol) to visualize live allocation and run AI risk audit."
                )}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <button
                type="button"
                onClick={onOpenWalletConnect}
                className="inline-flex h-8 items-center gap-1.5 rounded-[var(--radius-control)] bg-accent-solid px-3.5 text-xs font-semibold text-white transition hover:brightness-110"
              >
                <Wallet className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t("Kết nối / Soi ví Solana", "Connect / Watch Wallet")}</span>
              </button>
              <button
                type="button"
                onClick={() => setSourceMode("demo")}
                className="inline-flex h-8 items-center gap-1.5 rounded-[var(--radius-control)] border border-border bg-surface-2 px-3 text-xs font-medium text-zinc-200 transition hover:border-border-focus hover:bg-surface-3"
              >
                <span>{t("Quay lại Ví Demo ($1K)", "Back to Demo ($1K)")}</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 pb-10">
            {/* Row 1: 4 Overview KPI Cards */}
            <div
              data-testid="portfolio-kpi-grid"
              className="grid shrink-0 grid-cols-2 gap-2.5 @xl:grid-cols-4"
            >
              {/* KPI 1: Total Equity */}
              <div className="rounded-[var(--radius-panel)] border border-border bg-surface-0 px-3 py-2.5">
                <div className="text-[11px] font-medium text-zinc-400">
                  {t("Tổng tài sản ($)", "Total Equity ($)")}
                </div>
                <div
                  data-testid="portfolio-kpi-equity"
                  className="mt-1 font-mono text-base font-semibold tabular-nums text-zinc-50"
                >
                  {formatUsdExact(snapshot.totalEquityUsd)}
                </div>
                <div className="mt-0.5 text-[11px] text-zinc-500">
                  {t(
                    `${snapshot.rows.length} tài sản · ${sourceMode === "demo" ? "Giá nhảy live" : walletPortfolio?.rpcSource || "Mainnet RPC"}`,
                    `${snapshot.rows.length} assets · ${sourceMode === "demo" ? "Live mark-to-market" : walletPortfolio?.rpcSource || "Mainnet RPC"}`
                  )}
                </div>
              </div>

              {/* KPI 2: Net PnL (Demo) or On-Chain Exposure (Live) */}
              <div className="rounded-[var(--radius-panel)] border border-border bg-surface-0 px-3 py-2.5">
                <div className="text-[11px] font-medium text-zinc-400">
                  {sourceMode === "demo"
                    ? t("Lời/Lỗ ròng (PnL)", "Net PnL ($ & %)")
                    : t("Tài sản biến động", "Volatile Holdings")}
                </div>
                {sourceMode === "demo" ? (
                  <>
                    <div
                      data-testid="portfolio-kpi-pnl"
                      className={`mt-1 flex items-baseline gap-1.5 font-mono text-base font-semibold tabular-nums ${
                        (snapshot.totalPnlUsd ?? 0) > 0
                          ? "text-up"
                          : (snapshot.totalPnlUsd ?? 0) < 0
                            ? "text-down"
                            : "text-zinc-200"
                      }`}
                    >
                      <span>{formatSignedUsd(snapshot.totalPnlUsd ?? 0)}</span>
                      <span className="text-xs font-medium">
                        ({formatPortfolioSignedPct(snapshot.totalPnlPct ?? 0)})
                      </span>
                    </div>
                    <div className="mt-0.5 font-mono text-[11px] tabular-nums text-zinc-500">
                      {t("Vốn gốc:", "Baseline:")}{" "}
                      {formatUsdExact(snapshot.baselineUsdc ?? INITIAL_PAPER_USDC)} ·{" "}
                      {t("Đã chốt:", "Realized:")}{" "}
                      {formatSignedUsd(snapshot.realizedPnlUsd ?? 0)}
                    </div>
                  </>
                ) : (
                  <>
                    <div className="mt-1 font-mono text-base font-semibold tabular-nums text-zinc-100">
                      {formatUsdCompact(snapshot.positionsValueUsd)}
                    </div>
                    <div className="mt-0.5 text-[11px] text-zinc-500">
                      {displayedToken2022Count > 0
                        ? `${displayedToken2022Count}/${snapshot.rows.length} Token-2022 · ${snapshot.riskySharePct.toFixed(1)}% ${t("biến động", "volatile")}`
                        : snapshot.token2022Count > 0
                          ? `${snapshot.token2022Count}/${walletPortfolio?.tokenCount ?? snapshot.token2022Count} ${t("mint T22", "T22 mints")} · ${snapshot.riskySharePct.toFixed(1)}%`
                          : `${snapshot.riskySharePct.toFixed(1)}% ${t("biến động", "volatile")}`}
                    </div>
                  </>
                )}
              </div>

              {/* KPI 3: Available USDC (Demo) or Total Stablecoins (Live) */}
              <div className="rounded-[var(--radius-panel)] border border-border bg-surface-0 px-3 py-2.5">
                <div className="text-[11px] font-medium text-zinc-400">
                  {sourceMode === "demo"
                    ? t("USDC khả dụng", "Available USDC")
                    : t("Stablecoins", "Stablecoins")}
                </div>
                <div
                  data-testid="portfolio-kpi-usdc"
                  className="mt-1 flex items-baseline gap-1.5 font-mono text-base font-semibold tabular-nums text-accent"
                >
                  <span>
                    {formatUsdExact(
                      sourceMode === "demo"
                        ? snapshot.availableUsdcUsd
                        : snapshot.stableUsd
                    )}
                  </span>
                  <span className="text-xs font-medium text-zinc-400">
                    (
                    {(sourceMode === "demo" && snapshot.totalEquityUsd > 0
                      ? (snapshot.availableUsdcUsd / snapshot.totalEquityUsd) * 100
                      : snapshot.stablePct
                    ).toFixed(1)}
                    %)
                  </span>
                </div>
                <div className="mt-0.5 text-[11px] text-zinc-500">
                  {sourceMode === "demo" &&
                  snapshot.stableUsd - snapshot.availableUsdcUsd > 0.01
                    ? t(
                        `Tổng Stablecoin: ${formatUsdExact(snapshot.stableUsd)}`,
                        `Total stables: ${formatUsdExact(snapshot.stableUsd)}`
                      )
                    : t("Đệm thanh khoản & phòng thủ", "Dry powder & cash buffer")}
                </div>
              </div>

              {/* KPI 4: Concentration & Portfolio Risk */}
              <div className="rounded-[var(--radius-panel)] border border-border bg-surface-0 px-3 py-2.5">
                <div className="flex items-center justify-between gap-1.5 text-[11px] font-medium text-zinc-400">
                  <span className="whitespace-nowrap">
                    {t("Mức rủi ro", "Risk Level")}
                  </span>
                  <span
                    className={`shrink-0 rounded border px-1.5 py-0.2 text-[10px] font-semibold ${riskBadgeMeta.pill}`}
                  >
                    {snapshot.rows.length === 0 ? t("Trống", "Empty") : riskBadgeMeta.label}
                  </span>
                </div>
                <div
                  data-testid="portfolio-kpi-risk"
                  className={`mt-1 truncate font-mono text-base font-semibold tabular-nums ${riskBadgeMeta.tone}`}
                >
                  {snapshot.rows.length === 0
                    ? t("Ví trống ($0)", "Empty Wallet ($0)")
                    : snapshot.topVolatileSymbol
                      ? `${snapshot.topVolatileSymbol} ${snapshot.topVolatileSharePct.toFixed(1)}%`
                      : t("100% Tiền mặt", "100% Cash")}
                </div>
                <div className="mt-0.5 text-[11px] text-zinc-500">
                  {`Crypto ${pureCryptoSharePct.toFixed(1)}% · RWA ${snapshot.rwaSharePct.toFixed(1)}%`}
                </div>
              </div>
            </div>

            {/* Row 2: Visual Asset Allocation (Donut Chart + Group Stacked Bar) */}
            <div className="grid shrink-0 grid-cols-1 gap-3 @4xl:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
              {/* Left: Asset Allocation Donut Chart + Exact % Legend */}
              <div
                data-testid="portfolio-donut-card"
                className="@container/donut rounded-[var(--radius-panel)] border border-border bg-surface-0 p-3"
              >
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-zinc-100">
                    {t("Phân bổ tài sản chi tiết", "Asset Allocation")}
                  </span>
                  <span
                    data-testid="portfolio-total-pct"
                    className="rounded-[var(--radius-control)] border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-[10.5px] tabular-nums text-zinc-300"
                  >
                    {t("Tổng:", "Total:")} {totalPctSum.toFixed(1)}%
                  </span>
                </div>

                {snapshot.rows.length === 0 ? (
                  <div className="flex h-[180px] items-center justify-center text-xs text-zinc-500">
                    {t("Chưa có tài sản nào.", "No holdings to display.")}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 items-center gap-3 @[420px]/donut:grid-cols-[164px_minmax(0,1fr)]">
                    <div className="relative mx-auto h-[164px] w-[164px]">
                      <ResponsiveContainer width="100%" height={164} minWidth={1}>
                        <PieChart>
                          <Pie
                            data={donutRows}
                            dataKey="valueUsd"
                            nameKey="symbol"
                            cx="50%"
                            cy="50%"
                            innerRadius={48}
                            outerRadius={74}
                            paddingAngle={donutRows.length > 1 ? 2 : 0}
                            stroke="none"
                            isAnimationActive={false}
                          >
                            {donutRows.map((entry) => (
                              <Cell
                                key={
                                  "tokenProgram" in entry && entry.tokenProgram
                                    ? `${entry.mint}:${entry.tokenProgram}`
                                    : entry.mint
                                }
                                fill={entry.color}
                              />
                            ))}
                          </Pie>
                          <Tooltip
                            contentStyle={{
                              backgroundColor: "#1b171e",
                              border: "1px solid #2b232d",
                              borderRadius: 4,
                              fontSize: 11,
                            }}
                            formatter={(value: unknown, _name: unknown, item) => {
                              const v = typeof value === "number" ? value : Number(value ?? 0);
                              const row = item?.payload as PortfolioPositionRow | undefined;
                              return [
                                `${formatUsdExact(v)} (${(row?.weightPct ?? 0).toFixed(1)}%)`,
                                row?.symbol ?? "",
                              ];
                            }}
                          />
                        </PieChart>
                      </ResponsiveContainer>
                      {/* Center Donut Readout */}
                      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
                        <span className="text-[10px] uppercase tracking-wider text-zinc-500">
                          {t("Tổng", "Total")}
                        </span>
                        <span className="font-mono text-xs font-semibold tabular-nums text-zinc-100">
                          {formatUsdCompact(snapshot.totalEquityUsd)}
                        </span>
                      </div>
                    </div>

                    {/* Crisp Per-Asset Breakdown Legend — zero overlap at every container width */}
                    <div
                      data-testid="portfolio-donut-legend"
                      className="daneon-scroll min-w-0 max-h-[188px] space-y-1.5 overflow-y-auto pr-0.5"
                    >
                      {donutRows.map((row) => (
                        <div
                          key={
                            "tokenProgram" in row && row.tokenProgram
                              ? `${row.mint}:${row.tokenProgram}`
                              : row.mint
                          }
                          className="flex min-w-0 items-center justify-between gap-2 rounded-[var(--radius-control)] border border-border/70 bg-surface-1 px-2 py-1.5 text-xs"
                        >
                          <div className="flex min-w-0 items-center gap-1.5 overflow-hidden">
                            <span
                              className="h-2.5 w-2.5 shrink-0 rounded-full"
                              style={{ backgroundColor: row.color }}
                              aria-hidden="true"
                            />
                            <span className="truncate font-semibold text-zinc-100">
                              {row.symbol}
                            </span>
                            <span className="hidden shrink-0 rounded bg-surface-2 px-1 py-0.2 text-[10px] text-zinc-400 @[520px]/donut:inline">
                              {groupShortTag(row.group)}
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-2 font-mono text-[11px] tabular-nums">
                            <span className="text-zinc-200">
                              {row.valueUsd >= 10_000
                                ? formatUsdCompact(row.valueUsd)
                                : formatUsdExact(row.valueUsd)}
                            </span>
                            <span className="w-10 text-right font-semibold text-zinc-300">
                              {row.weightPct.toFixed(1)}%
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Right: Asset Group Stacked Bar (Stablecoin vs Crypto vs RWA) */}
              <div
                data-testid="portfolio-group-card"
                className="flex flex-col justify-between gap-3 rounded-[var(--radius-panel)] border border-border bg-surface-0 p-3"
              >
                <div>
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-zinc-100">
                      {t("Phân nhóm tài sản", "Asset Class Breakdown")}
                    </span>
                    <span className="font-mono text-[10.5px] text-zinc-400">
                      Stablecoin · Crypto · RWA
                    </span>
                  </div>

                  {/* Stacked Horizontal Bar */}
                  <div className="flex h-3 w-full overflow-hidden rounded-full bg-surface-3">
                    {snapshot.groups.map((g) => (
                      <div
                        key={g.group}
                        title={`${groupLabel(g.group, isVi)}: ${g.weightPct.toFixed(1)}%`}
                        style={{
                          width: `${g.weightPct}%`,
                          backgroundColor: g.color,
                        }}
                        className="h-full transition-[width] duration-200"
                      />
                    ))}
                  </div>

                  {/* 3 Group Rows */}
                  <div className="mt-3 space-y-2">
                    {snapshot.groups.map((g) => (
                      <div
                        key={g.group}
                        className="flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-border/70 bg-surface-1 px-2.5 py-2 text-xs"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <span
                            className="h-2.5 w-2.5 shrink-0 rounded-full"
                            style={{ backgroundColor: g.color }}
                            aria-hidden="true"
                          />
                          <div className="min-w-0">
                            <div className="truncate font-medium text-zinc-200">
                              {groupLabel(g.group, isVi)}
                            </div>
                            <div className="text-[10.5px] text-zinc-500">
                              {g.count} {t("tài sản", g.count === 1 ? "asset" : "assets")}
                            </div>
                          </div>
                        </div>
                        <div className="shrink-0 text-right font-mono tabular-nums">
                          <div className="text-xs font-semibold text-zinc-100">
                            {formatUsdExact(g.valueUsd)}
                          </div>
                          <div className="text-[11px] text-zinc-400">
                            {g.weightPct.toFixed(1)}%
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Contextual Risk Tip -> 1-Click AI Rebalance */}
                <div className="flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2.5 py-2 text-[11px]">
                  <div className="flex min-w-0 items-center gap-1.5 text-zinc-300">
                    <ShieldAlert
                      className={`h-3.5 w-3.5 shrink-0 ${
                        snapshot.riskLevel === "high"
                          ? "text-down"
                          : snapshot.riskLevel === "medium"
                            ? "text-amber-300"
                            : "text-accent"
                      }`}
                      aria-hidden="true"
                    />
                    <span className="truncate">
                      {snapshot.rwaSharePct === 0 && snapshot.riskySharePct >= 25
                        ? t(
                            "0% PAXG — mô phỏng tái cân bằng -30%",
                            "0% PAXG — simulate -30% rebalance"
                          )
                        : t(
                            "Kiểm tra sốc -30% & soi Token-2022",
                            "Stress-test -30% & audit Token-2022"
                          )}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={handleRunAiSurgery}
                    className="inline-flex shrink-0 items-center gap-0.5 font-semibold text-accent hover:underline"
                  >
                    <span>{t("Chạy AI", "Run AI")}</span>
                    <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                  </button>
                </div>
              </div>
            </div>

            {/* Row 3: Detailed Positions Table */}
            <div
              data-testid="portfolio-positions-table"
              className="shrink-0 overflow-hidden rounded-[var(--radius-panel)] border border-border bg-surface-0"
            >
              <div className="flex items-center justify-between gap-2 border-b border-border bg-surface-2 px-3 py-2">
                <span className="text-xs font-semibold text-zinc-100">
                  {t("Vị thế chi tiết", "Detailed Positions")} ({snapshot.rows.length})
                </span>
                <span className="text-[11px] text-zinc-400">
                  {t("Giá cập nhật trực tiếp theo thị trường", "Live market prices synced")}
                </span>
              </div>
              <div
                tabIndex={0}
                role="region"
                aria-label={t("Bảng vị thế chi tiết", "Detailed positions table")}
                className="overflow-x-auto daneon-scroll"
              >
                <table className="w-full border-collapse text-left font-mono text-[11px] tabular-nums">
                  <thead className="bg-surface-1 font-sans text-[10.5px] uppercase text-zinc-400">
                    <tr className="border-b border-border">
                      <th scope="col" className="whitespace-nowrap px-2.5 py-2 font-medium">
                        {t("Tài sản", "Asset")}
                      </th>
                      <th scope="col" className="whitespace-nowrap px-2 py-2 text-right font-medium">
                        {t("Số lượng", "Qty")}
                      </th>
                      <th scope="col" className="hidden whitespace-nowrap px-2 py-2 text-right font-medium @[860px]:table-cell">
                        {t("Giá vốn", "Avg Entry")}
                      </th>
                      <th scope="col" className="whitespace-nowrap px-2 py-2 text-right font-medium">
                        {t("Giá", "Price")}
                      </th>
                      <th scope="col" className="whitespace-nowrap px-2 py-2 text-right font-medium">
                        {t("Giá trị", "Value")}
                      </th>
                      <th scope="col" className="hidden whitespace-nowrap px-2 py-2 text-right font-medium @[760px]:table-cell">
                        {t("Tỷ trọng", "Weight")}
                      </th>
                      <th scope="col" className="whitespace-nowrap px-2 py-2 text-right font-medium">
                        PnL
                      </th>
                      <th scope="col" className="whitespace-nowrap px-2.5 py-2 text-right font-medium">
                        {t("Thao tác", "Actions")}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {snapshot.rows.map((row) => {
                      const isSelling = sellingMint === row.mint;
                      const pnlVal = row.unrealizedPnlUsd;
                      const pnlPct = row.unrealizedPnlPct;
                      const pnlTone =
                        pnlVal === null || row.group === "stable"
                          ? "text-zinc-500"
                          : pnlVal > 0
                            ? "text-up"
                            : pnlVal < 0
                              ? "text-down"
                              : "text-zinc-300";

                      return (
                        <tr
                          key={
                            "tokenProgram" in row && row.tokenProgram
                              ? `${row.mint}:${row.tokenProgram}`
                              : row.mint
                          }
                          data-testid={`portfolio-pos-row-${row.symbol}`}
                          className="transition-colors hover:bg-surface-2/50"
                        >
                          <td className="whitespace-nowrap px-2.5 py-2">
                            <div className="flex items-center gap-1.5">
                              <span
                                className="h-2.5 w-2.5 shrink-0 rounded-full"
                                style={{ backgroundColor: row.color }}
                                aria-hidden="true"
                              />
                              <span className="font-semibold text-zinc-100">
                                {row.symbol}
                              </span>
                              <span className="hidden rounded bg-surface-2 px-1 py-0.2 font-sans text-[10px] text-zinc-400 @[640px]:inline">
                                {groupShortTag(row.group)}
                              </span>
                              {row.tokenProgram === "token-2022" && (
                                <span className="rounded border border-amber-400/35 bg-amber-400/10 px-1 py-0.2 text-[9.5px] font-semibold text-amber-300">
                                  T22
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="whitespace-nowrap px-2 py-2 text-right text-zinc-200">
                            {formatQtyAdaptive(row.amount)}
                          </td>
                          <td className="hidden whitespace-nowrap px-2 py-2 text-right text-zinc-400 @[860px]:table-cell">
                            {row.avgEntryPriceUsd !== null
                              ? formatPositionPrice(row.avgEntryPriceUsd)
                              : "—"}
                          </td>
                          <td className="whitespace-nowrap px-2 py-2 text-right text-zinc-100">
                            <div>{formatPositionPrice(row.livePriceUsd)}</div>
                            {row.avgEntryPriceUsd !== null && row.mint !== PORTFOLIO_USDC_MINT && (
                              <div className="text-[10px] text-zinc-500 @[860px]:hidden">
                                {t("Vốn", "Avg")} {formatPositionPrice(row.avgEntryPriceUsd)}
                              </div>
                            )}
                          </td>
                          <td className="whitespace-nowrap px-2 py-2 text-right font-semibold text-zinc-100">
                            <div>{formatUsdExact(row.valueUsd)}</div>
                            <div className="text-[10px] font-normal text-zinc-500 @[760px]:hidden">
                              {row.weightPct.toFixed(1)}%
                            </div>
                          </td>
                          <td className="hidden whitespace-nowrap px-2 py-2 text-right text-zinc-300 @[760px]:table-cell">
                            {row.weightPct.toFixed(1)}%
                          </td>
                          <td className={`whitespace-nowrap px-2 py-2 text-right font-medium ${pnlTone}`}>
                            {pnlVal !== null && row.mint !== PORTFOLIO_USDC_MINT ? (
                              <div>
                                <div>{formatSignedUsd(pnlVal)}</div>
                                <div className="text-[10px] opacity-85">
                                  {formatSignedPct(pnlPct ?? 0)}
                                </div>
                              </div>
                            ) : (
                              "—"
                            )}
                          </td>
                          <td className="whitespace-nowrap px-2.5 py-2 text-right font-sans">
                            <div className="inline-flex items-center justify-end gap-1">
                              {row.mint !== PORTFOLIO_USDC_MINT && (
                                <button
                                  type="button"
                                  data-testid={`portfolio-open-chart-${row.symbol}`}
                                  onClick={() =>
                                    onOpenPoolChart(
                                      row.poolAddress || poolAddressByMint[row.mint] || "",
                                      row.symbol
                                    )
                                  }
                                  className="inline-flex h-6 items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-2 px-1.5 text-[11px] font-medium text-zinc-200 transition-colors hover:border-border-focus hover:bg-surface-3 hover:text-accent"
                                >
                                  <BarChart2 className="h-3 w-3 shrink-0" aria-hidden="true" />
                                  <span>{t("Biểu đồ", "Chart")}</span>
                                </button>
                              )}
                              {row.canSellDemo && (
                                <button
                                  type="button"
                                  data-testid={`portfolio-sell-${row.symbol}`}
                                  disabled={Boolean(sellingMint)}
                                  onClick={() => void handleQuickDemoSell(row)}
                                  className="inline-flex h-6 items-center gap-1 rounded-[var(--radius-control)] border border-down/40 bg-down/10 px-1.5 text-[11px] font-semibold text-down transition-colors hover:bg-down/20 disabled:opacity-50"
                                >
                                  {isSelling && (
                                    <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                                  )}
                                  <span>{t("Bán", "Sell")}</span>
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Row 3.5: Active Multi-Step Strategy Workflows */}
            {filteredStrategyRuns.length > 0 && (
              <div
                data-testid="portfolio-strategy-workflows"
                className="shrink-0 rounded-[var(--radius-panel)] border border-border bg-surface-0"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-t-[calc(var(--radius-panel)-1px)] border-b border-border bg-surface-2 px-3 py-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <Workflow className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
                    <span className="text-xs font-semibold text-zinc-100">
                      {t(
                        `Quy trình & Chiến lược đang theo dõi (${filteredStrategyRuns.length})`,
                        `Tracked Strategy Workflows (${filteredStrategyRuns.length})`
                      )}
                    </span>
                  </div>
                  <span
                    data-testid="portfolio-strategy-isolation-note"
                    className="text-[11px] leading-snug text-zinc-400"
                  >
                    {sourceMode === "demo"
                      ? t(
                          `Kịch bản mô phỏng (tách biệt với số dư giao ngay ${formatUsdCompact(paperWallet.depositedUsdc ?? 1_000)})`,
                          `Simulated strategy scenarios (tracked separately from ${formatUsdCompact(paperWallet.depositedUsdc ?? 1_000)} spot balance)`
                        )
                      : t("Đồng bộ Mainnet", "Mainnet Linked")}
                  </span>
                </div>

                <div className="divide-y divide-border">
                  {filteredStrategyRuns.map((run) => {
                    // Resolve the ACTUAL tracked reference pool & price symbol so we NEVER mislabel SOL's price as jitoSOL!
                    const refPoolByAddr = run.poolAddress
                      ? poolsByAddress.get(run.poolAddress)
                      : undefined;
                    const refPoolByMint = pools.find(
                      (p) => p.baseMint === run.baseMint
                    );
                    const solPool = pools.find(
                      (p) => p.baseMint === PORTFOLIO_SOL_MINT
                    );
                    const solLivePrice =
                      livePricesByMint[PORTFOLIO_SOL_MINT] ?? solPool?.priceUsd ?? 0;
                    const upperRunSym = (run.baseSymbol || "").trim().toUpperCase();
                    const isLstSymbol =
                      upperRunSym === "JITOSOL" ||
                      upperRunSym === "MSOL" ||
                      upperRunSym === "BSOL";
                    const entryMatchesSolSpot =
                      solLivePrice > 0 &&
                      run.entryPriceUsd > 0 &&
                      Math.abs(run.entryPriceUsd - solLivePrice) / solLivePrice <= 0.08;

                    let trackedPriceLabel: string;
                    let livePrice: number;
                    if (refPoolByAddr) {
                      trackedPriceLabel = `${refPoolByAddr.baseSymbol}/${refPoolByAddr.quoteSymbol}`;
                      livePrice =
                        livePricesByMint[refPoolByAddr.baseMint] ??
                        (refPoolByAddr.priceUsd > 0
                          ? refPoolByAddr.priceUsd
                          : run.entryPriceUsd);
                    } else if (
                      run.baseMint === PORTFOLIO_SOL_MINT ||
                      (isLstSymbol && entryMatchesSolSpot)
                    ) {
                      trackedPriceLabel = "SOL/USDC";
                      livePrice =
                        solLivePrice > 0 ? solLivePrice : run.entryPriceUsd;
                    } else if (refPoolByMint) {
                      trackedPriceLabel = `${refPoolByMint.baseSymbol}/${refPoolByMint.quoteSymbol}`;
                      livePrice =
                        livePricesByMint[refPoolByMint.baseMint] ??
                        (refPoolByMint.priceUsd > 0
                          ? refPoolByMint.priceUsd
                          : run.entryPriceUsd);
                    } else {
                      trackedPriceLabel = run.baseSymbol || "SOL/USDC";
                      livePrice =
                        livePricesByMint[run.baseMint] ?? run.entryPriceUsd;
                    }

                    const liveStatus = computeStrategyRunLiveStatus(run, livePrice);
                    const linkedNodeExists = Boolean(
                      run.sourceGenUiNodeId &&
                        graphNodes.some((n) => n.id === run.sourceGenUiNodeId)
                    );
                    const statusBadgeClass =
                      run.status === "completed"
                        ? "border-up/35 bg-up/12 text-up"
                        : run.status === "halted_risk"
                          ? "border-down/35 bg-down/10 text-down"
                          : run.status === "closed"
                            ? "border-border bg-surface-2 text-zinc-400"
                            : "border-accent-solid/35 bg-accent-solid/12 text-accent";
                    const statusLabel =
                      run.status === "completed"
                        ? t(
                            `✓ Hoàn tất ${liveStatus.completedSteps}/${liveStatus.totalSteps}`,
                            `✓ Completed ${liveStatus.completedSteps}/${liveStatus.totalSteps}`
                          )
                        : run.status === "halted_risk"
                          ? t("✗ Dừng an toàn", "✗ Safety Halted")
                          : run.status === "closed"
                            ? t("Đã đóng", "Closed")
                            : t(
                                `Đang chạy ${liveStatus.completedSteps}/${liveStatus.totalSteps}`,
                                `In Progress ${liveStatus.completedSteps}/${liveStatus.totalSteps}`
                              );

                    return (
                      <div
                        key={run.id}
                        data-testid={`portfolio-workflow-run-${run.id}`}
                        className="flex flex-col gap-2.5 px-3 py-3 text-[11px]"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                            <span className="truncate font-semibold text-zinc-100">
                              {isVi ? run.titleVi : run.titleEn}
                            </span>
                            <span
                              className={`rounded-[3px] border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${statusBadgeClass}`}
                            >
                              {statusLabel}
                            </span>
                            <span className="rounded-[3px] border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                              {run.executionMode === "batch"
                                ? t("Chạy 1 lần", "1-Click Batch")
                                : t("Từng bước", "Step-by-Step")}
                            </span>
                            {liveStatus.rangeState !== "none" && (
                              <span
                                className={`rounded-[3px] border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                                  liveStatus.rangeState === "in_range"
                                    ? "border-up/35 bg-up/10 text-up"
                                    : "border-amber-400/35 bg-amber-400/10 text-amber-300"
                                }`}
                              >
                                {liveStatus.rangeState === "in_range"
                                  ? t("Trong khung", "In-Range")
                                  : t("Ngoài khung", "Out-of-Range")}
                                {run.lowerPriceUsd && run.upperPriceUsd
                                  ? ` [${formatTokenPrice(run.lowerPriceUsd)}–${formatTokenPrice(run.upperPriceUsd)}]`
                                  : ""}
                              </span>
                            )}
                          </div>

                          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                            <span
                              data-testid={`portfolio-workflow-price-${run.id}`}
                              className="font-mono tabular-nums text-zinc-300"
                            >
                              {formatUsdExact(run.capitalUsd)} · {trackedPriceLabel}{" "}
                              {formatTokenPrice(liveStatus.livePriceUsd)} (
                              <span
                                className={
                                  liveStatus.priceChangePct >= 0
                                    ? "text-up"
                                    : "text-down"
                                }
                              >
                                {formatSignedPct(liveStatus.priceChangePct)}
                              </span>
                              )
                            </span>
                            {linkedNodeExists && run.sourceGenUiNodeId && (
                              <button
                                type="button"
                                onClick={() => requestFocusNode(run.sourceGenUiNodeId!)}
                                className="inline-flex h-6 items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-2 px-2 text-[10.5px] font-medium text-zinc-200 hover:border-border-focus hover:text-zinc-50"
                              >
                                <span>{t("Mở Micro-App", "Open App")}</span>
                              </button>
                            )}
                            {run.status !== "closed" ? (
                              <button
                                type="button"
                                onClick={() => closeStrategyRun(run.id)}
                                className="inline-flex h-6 items-center rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 text-[10.5px] font-medium text-zinc-400 hover:border-border-focus hover:text-zinc-100"
                              >
                                {t("Đóng", "Close")}
                              </button>
                            ) : (
                              <button
                                type="button"
                                aria-label={t("Xóa lịch sử quy trình", "Remove workflow")}
                                onClick={() => removeStrategyRun(run.id)}
                                className="inline-flex h-6 w-6 items-center justify-center rounded-[var(--radius-control)] border border-border bg-surface-1 text-zinc-500 hover:border-border-focus hover:text-zinc-200"
                              >
                                <X className="h-3 w-3" aria-hidden="true" />
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 pb-0.5">
                          {run.steps.map((st) => {
                            const pillClass =
                              st.state === "executed"
                                ? "border-up/30 bg-up/10 text-up"
                                : st.state === "blocked" || st.state === "error"
                                  ? "border-down/30 bg-down/10 text-down"
                                  : st.state === "simulated"
                                    ? "border-accent-solid/30 bg-accent-solid/10 text-accent"
                                    : "border-border bg-surface-2 text-zinc-400";
                            return (
                              <span
                                key={st.stepId}
                                className={`inline-flex max-w-full items-center gap-1 rounded-[3px] border px-2 py-0.5 font-mono text-[10.5px] leading-snug ${pillClass}`}
                              >
                                <span className="shrink-0">
                                  {st.state === "executed"
                                    ? "✓"
                                    : st.state === "blocked"
                                      ? "✗"
                                      : "•"}
                                </span>
                                <span className="break-words">
                                  {st.stepNumber}. {isVi ? st.titleVi : st.titleEn}
                                </span>
                              </span>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Row 4: Recent Order History */}
            <div
              data-testid="portfolio-order-history"
              className="shrink-0 overflow-hidden rounded-[var(--radius-panel)] border border-border bg-surface-0"
            >
              <div className="flex items-center justify-between gap-2 border-b border-border bg-surface-2 px-3 py-2">
                <span className="text-xs font-semibold text-zinc-100">
                  {t("Lịch sử giao dịch gần đây", "Recent Order History")}
                  {sourceMode === "demo"
                    ? ` (${paperWallet.trades.length})`
                    : filteredLiveTrades.length > 0
                      ? ` (${filteredLiveTrades.length})`
                      : ""}
                </span>
                {sourceMode === "demo" ? (
                  <div className="flex items-center gap-2">
                    <span className="hidden font-mono text-[10.5px] text-zinc-400 @[560px]:inline">
                      {t(
                        "Jupiter · Mô phỏng Mainnet (Kiểm tra thử)",
                        "Jupiter · Simulated Mainnet Dry-Run"
                      )}
                    </span>
                    {paperWallet.trades.length > 0 && (
                      <button
                        type="button"
                        data-testid="portfolio-export-csv-btn"
                        onClick={handleExportOrdersCsv}
                        className="inline-flex h-6 items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 text-[11px] font-medium text-zinc-300 transition-colors hover:border-border-focus hover:text-accent"
                      >
                        <Download className="h-3 w-3" aria-hidden="true" />
                        <span>CSV</span>
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    {filteredLiveTrades.length > 0 && (
                      <button
                        type="button"
                        data-testid="portfolio-export-live-csv-btn"
                        onClick={handleExportLiveOrdersCsv}
                        className="inline-flex h-6 items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 text-[11px] font-medium text-zinc-300 transition-colors hover:border-border-focus hover:text-accent"
                      >
                        <Download className="h-3 w-3" aria-hidden="true" />
                        <span>CSV</span>
                      </button>
                    )}
                    {walletAddress && (
                      <a
                        href={`https://solscan.io/account/${walletAddress}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-accent hover:underline"
                      >
                        <span>{t("Xem trên Solscan", "View on Solscan")}</span>
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    )}
                  </div>
                )}
              </div>

              {sourceMode === "live" ? (
                <div className="divide-y divide-border">
                  {filteredLiveTrades.length > 0 && (
                    <div
                      tabIndex={0}
                      role="region"
                      aria-label={t(
                        "Bảng lịch sử lệnh ví thật",
                        "Live wallet order history table"
                      )}
                      data-testid="live-order-history-table"
                      className="overflow-x-auto daneon-scroll"
                    >
                      <table className="w-full border-collapse text-left font-mono text-[11px] tabular-nums">
                        <thead className="bg-surface-1 font-sans text-[10.5px] uppercase text-zinc-400">
                          <tr className="border-b border-border">
                            <th scope="col" className="whitespace-nowrap px-2.5 py-2 font-medium">
                              {t("Thời gian", "Time")}
                            </th>
                            <th scope="col" className="whitespace-nowrap px-2 py-2 font-medium">
                              {t("Loại", "Side")}
                            </th>
                            <th scope="col" className="whitespace-nowrap px-2 py-2 font-medium">
                              {t("Cặp & Số lượng", "Pair & Fill")}
                            </th>
                            <th scope="col" className="whitespace-nowrap px-2 py-2 text-right font-medium">
                              {t("Giá trị", "Notional")}
                            </th>
                            <th scope="col" className="hidden whitespace-nowrap px-2 py-2 font-medium @[720px]:table-cell">
                              {t("Trạng thái", "Status")}
                            </th>
                            <th scope="col" className="whitespace-nowrap px-2.5 py-2 text-right font-medium">
                              {t("Giao dịch", "Tx Proof")}
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border">
                          {filteredLiveTrades.slice(0, 20).map((tr: LiveTradeRecord) => {
                            const statusTone =
                              tr.confirmationStatus === "finalized" ||
                              tr.confirmationStatus === "confirmed"
                                ? "border-up/35 bg-up/10 text-up"
                                : tr.confirmationStatus === "failed"
                                  ? "border-down/35 bg-down/10 text-down"
                                  : "border-amber-400/35 bg-amber-400/10 text-amber-300";
                            return (
                              <tr key={tr.id} className="transition-colors hover:bg-surface-2/60">
                                <td className="whitespace-nowrap px-2.5 py-2 text-zinc-400">
                                  {formatOrderTime(tr.timestamp, locale)}
                                </td>
                                <td className="whitespace-nowrap px-2 py-2 font-sans">
                                  <span
                                    className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                                      tr.side === "buy"
                                        ? "border-up/35 bg-up/10 text-up"
                                        : "border-down/35 bg-down/10 text-down"
                                    }`}
                                  >
                                    {tr.side === "buy" ? t("MUA", "BUY") : t("BÁN", "SELL")}
                                  </span>
                                </td>
                                <td className="whitespace-nowrap px-2 py-2 text-zinc-200">
                                  {tr.inAmountUi.toLocaleString("en-US", {
                                    maximumFractionDigits: tr.inSymbol === "USDC" ? 2 : 4,
                                  })}{" "}
                                  {tr.inSymbol} →{" "}
                                  <strong className="text-zinc-50">
                                    {tr.outAmountUi.toLocaleString("en-US", {
                                      maximumFractionDigits: tr.outSymbol === "USDC" ? 2 : 4,
                                    })}{" "}
                                    {tr.outSymbol}
                                  </strong>
                                </td>
                                <td className="whitespace-nowrap px-2 py-2 text-right text-zinc-100">
                                  {formatUsdExact(tr.notionalUsd)}
                                </td>
                                <td className="hidden whitespace-nowrap px-2 py-2 font-sans @[720px]:table-cell">
                                  <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${statusTone}`}>
                                    {tr.confirmationStatus.toUpperCase()}
                                  </span>
                                </td>
                                <td className="whitespace-nowrap px-2.5 py-2 text-right">
                                  <a
                                    href={`https://solscan.io/tx/${tr.signature}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 font-mono text-accent hover:underline"
                                  >
                                    <span>{shortenSolanaAddress(tr.signature)}</span>
                                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                                  </a>
                                  {tr.mainnetSlot !== null && (
                                    <div className="text-[10px] text-zinc-500">
                                      #{tr.mainnetSlot.toLocaleString("en-US")}
                                      {tr.unitsConsumed !== null
                                        ? ` · ${tr.unitsConsumed.toLocaleString("en-US")} CU`
                                        : ""}
                                    </div>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                  <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-3 text-xs text-zinc-400">
                    <span>
                      {filteredLiveTrades.length > 0
                        ? t(
                            "Các lệnh ký qua DaNeon được lưu cùng chữ ký & Mainnet Slot ở trên; xem toàn bộ lịch sử ví trên Solscan.",
                            "Orders signed via DaNeon are logged with signatures & Mainnet Slots above; full historical ledger is indexed on Solscan."
                          )
                        : t(
                            "Chưa có lệnh ví thật ký trong phiên này. Tra cứu lịch sử on-chain đầy đủ trực tiếp trên Solscan.",
                            "No live swaps signed in this session yet. Full on-chain wallet signatures are indexed directly on Solscan."
                          )}
                    </span>
                    {walletAddress && (
                      <a
                        href={`https://solscan.io/account/${walletAddress}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-2 px-2.5 py-1 text-[11px] font-medium text-zinc-200 hover:border-border-focus hover:text-accent"
                      >
                        <span>Solscan ({shortenSolanaAddress(walletAddress)})</span>
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    )}
                  </div>
                </div>
              ) : paperWallet.trades.length === 0 ? (
                <div className="px-3 py-5 text-center text-xs text-zinc-500">
                  {t(
                    "Chưa có lệnh Demo nào. Hãy mua thử token ở khung Hoán đổi Jupiter bên phải để xem lệnh khớp kèm bằng chứng Mainnet Slot & Compute Units.",
                    "No Demo orders yet. Place a trade in the Jupiter Swap panel to record fills with live Mainnet Slot & Compute Units proof."
                  )}
                </div>
              ) : (
                <div
                  tabIndex={0}
                  role="region"
                  aria-label={t("Bảng lịch sử giao dịch", "Recent order history table")}
                  className="overflow-x-auto daneon-scroll"
                >
                  <table className="w-full border-collapse text-left font-mono text-[11px] tabular-nums">
                    <thead className="bg-surface-1 font-sans text-[10.5px] uppercase text-zinc-400">
                      <tr className="border-b border-border">
                        <th scope="col" className="whitespace-nowrap px-2.5 py-2 font-medium">
                          {t("Thời gian", "Time")}
                        </th>
                        <th scope="col" className="whitespace-nowrap px-2 py-2 font-medium">
                          {t("Loại", "Side")}
                        </th>
                        <th scope="col" className="whitespace-nowrap px-2 py-2 font-medium">
                          {t("Cặp & Số lượng", "Pair & Fill")}
                        </th>
                        <th scope="col" className="whitespace-nowrap px-2 py-2 text-right font-medium">
                          {t("Giá trị", "Notional")}
                        </th>
                        <th scope="col" className="hidden whitespace-nowrap px-2 py-2 font-medium @[720px]:table-cell">
                          {t("Tuyến", "Route")}
                        </th>
                        <th scope="col" className="hidden whitespace-nowrap px-2 py-2 text-right font-medium @[820px]:table-cell">
                          {t("Trượt", "Impact")}
                        </th>
                        <th scope="col" className="whitespace-nowrap px-2.5 py-2 text-right font-medium">
                          {t("Mô phỏng Slot", "Sim Slot")}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {paperWallet.trades.slice(0, 20).map((tr: PaperTradeRecord) => {
                        const isExpanded = expandedTradeId === tr.id;
                        const routeStr =
                          tr.routeLabels.length > 0
                            ? tr.routeLabels.slice(0, 2).join(" → ")
                            : "Jupiter Direct";
                        return (
                          <tr
                            key={tr.id}
                            onClick={() =>
                              setExpandedTradeId((cur) => (cur === tr.id ? null : tr.id))
                            }
                            title={t(
                              "Nhấn để xem chi tiết biên lai lệnh mô phỏng",
                              "Click to toggle simulated order receipt details"
                            )}
                            className="cursor-pointer transition-colors hover:bg-surface-2/60"
                          >
                            <td className="whitespace-nowrap px-2.5 py-2 text-zinc-400">
                              <div>{formatOrderTime(tr.timestamp, locale)}</div>
                              {isExpanded && (
                                <div className="mt-0.5 text-[10px] text-zinc-500">
                                  {t("Lệnh Demo (ảo)", "Paper fill")}
                                </div>
                              )}
                            </td>
                            <td className="whitespace-nowrap px-2 py-2 font-sans">
                              <span
                                className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                                  tr.side === "buy"
                                    ? "border-up/35 bg-up/10 text-up"
                                    : "border-down/35 bg-down/10 text-down"
                                }`}
                              >
                                {tr.side === "buy" ? t("MUA", "BUY") : t("BÁN", "SELL")}
                              </span>
                            </td>
                            <td className="whitespace-nowrap px-2 py-2 text-zinc-200">
                              <div>
                                {tr.inAmountUi.toLocaleString("en-US", {
                                  maximumFractionDigits: tr.inSymbol === "USDC" ? 2 : 4,
                                })}{" "}
                                {tr.inSymbol} →{" "}
                                <strong className="text-zinc-50">
                                  {tr.outAmountUi.toLocaleString("en-US", {
                                    maximumFractionDigits: tr.outSymbol === "USDC" ? 2 : 4,
                                  })}{" "}
                                  {tr.outSymbol}
                                </strong>
                              </div>
                              {isExpanded && (
                                <div className="mt-0.5 font-sans text-[10px] text-zinc-400">
                                  {routeStr} · {t("Trượt", "Impact")}{" "}
                                  {tr.priceImpactPct.toFixed(2)}%
                                </div>
                              )}
                            </td>
                            <td className="whitespace-nowrap px-2 py-2 text-right text-zinc-100">
                              <div>{formatUsdExact(tr.notionalUsd)}</div>
                              {typeof tr.realizedPnlUsd === "number" && (
                                <div
                                  className={`text-[10px] ${
                                    tr.realizedPnlUsd >= 0 ? "text-up" : "text-down"
                                  }`}
                                >
                                  PnL {formatSignedUsd(tr.realizedPnlUsd)}
                                </div>
                              )}
                            </td>
                            <td className="hidden max-w-[140px] truncate whitespace-nowrap px-2 py-2 font-sans text-zinc-300 @[720px]:table-cell">
                              {routeStr}
                            </td>
                            <td
                              className={`hidden whitespace-nowrap px-2 py-2 text-right @[820px]:table-cell ${
                                tr.priceImpactPct >= 1
                                  ? "text-amber-300"
                                  : "text-zinc-300"
                              }`}
                            >
                              {tr.priceImpactPct.toFixed(2)}%
                            </td>
                            <td className="whitespace-nowrap px-2.5 py-2 text-right text-zinc-300">
                              <div>
                                {tr.mainnetSlot !== null
                                  ? `#${tr.mainnetSlot.toLocaleString("en-US")}`
                                  : t("Mô phỏng", "Dry-Run")}
                              </div>
                              {tr.unitsConsumed !== null && (
                                <div className="text-[10px] text-accent">
                                  {tr.unitsConsumed.toLocaleString("en-US")} CU
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default PortfolioPanel;
