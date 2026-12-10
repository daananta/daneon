"use client";

import { useMemo, useState } from "react";
import {
  ArrowRight,
  BarChart2,
  Download,
  ExternalLink,
  Loader2,
  Wallet,
  X,
} from "lucide-react";
import { toast } from "sonner";
import {
  formatSignedUsd,
  formatTokenPrice,
  formatUsdCompact,
} from "@/lib/format";
import { localizeGenUiTitle } from "@/lib/genui/localize-spec";
import { useLanguage } from "@/lib/i18n";
import { useLiveMintPrices } from "@/lib/live-tick-hub";
import {
  INITIAL_PAPER_USDC,
  buildSafePoolPricesByMint,
  executePaperSell,
  rawAmountToUi,
  sanitizePositionPoolAddress,
  type PaperTradeRecord,
} from "@/lib/paper-wallet";
import { KNOWN_MINT_DECIMALS } from "@/lib/solana-onchain";
import { uiAmountToRawString } from "@/lib/swap-utils";
import {
  PORTFOLIO_SOL_MINT,
  PORTFOLIO_USDC_MINT,
  buildDemoPortfolioAnalytics,
  buildLivePortfolioAnalytics,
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
  walletMode?: "connected" | "watch" | null;
  walletPortfolio: SolanaWalletPortfolio | null;
  onOpenWalletConnect: () => void;
  onOpenPoolChart: (poolAddress: string, symbol: string) => void;
  onRunAiPrompt: (prompt: string) => void;
}

function formatUsdExact(val: number): string {
  if (!Number.isFinite(val)) return "$0.00";
  const safeVal = Math.abs(val) < 0.005 ? 0 : val;
  const abs = Math.abs(safeVal);
  if (abs < 1_000) {
    return `$${safeVal.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  }
  const whole = Math.abs(abs - Math.round(abs)) < 0.005;
  return `$${safeVal.toLocaleString("en-US", {
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatQtyAdaptive(amount: number): string {
  if (!Number.isFinite(amount)) return "0";
  const abs = Math.abs(amount);
  const sign = amount < 0 ? "-" : "";
  if (abs >= 1e12) return `${sign}${(abs / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `${sign}${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(2)}M`;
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

function formatPnlDisplay(
  pnlUsd: number,
  pnlPct?: number | null
): { usdText: string; pctText: string | null; toneClass: string } {
  if (!Number.isFinite(pnlUsd) || Math.abs(pnlUsd) < 0.01) {
    return {
      usdText: "$0.00",
      pctText: pnlPct !== undefined && pnlPct !== null ? "0.0%" : null,
      toneClass: "text-zinc-400",
    };
  }
  const sign = pnlUsd > 0 ? "+" : "-";
  const abs = Math.abs(pnlUsd);
  return {
    usdText: `${sign}$${abs.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`,
    pctText:
      pnlPct !== undefined && pnlPct !== null
        ? formatPortfolioSignedPct(pnlPct)
        : null,
    toneClass: pnlUsd > 0 ? "text-up" : "text-down",
  };
}

function formatPositionPrice(val: number): string {
  if (!Number.isFinite(val) || val <= 0) return "—";
  return formatTokenPrice(val);
}

function formatRunTime(iso: string, locale: "vi" | "en"): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  const dd = pad(d.getDate());
  const mm = pad(d.getMonth() + 1);
  const hh = pad(d.getHours());
  const min = pad(d.getMinutes());
  return locale === "vi" ? `${dd}/${mm} ${hh}:${min}` : `${mm}/${dd} ${hh}:${min}`;
}

function formatOrderTime(iso: string, locale: "vi" | "en"): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const pad = (n: number) => String(n).padStart(2, "0");
  const dd = pad(d.getDate());
  const mm = pad(d.getMonth() + 1);
  const hh = pad(d.getHours());
  const min = pad(d.getMinutes());
  const sec = pad(d.getSeconds());
  const datePart = locale === "vi" ? `${dd}/${mm}` : `${mm}/${dd}`;
  return `${datePart} ${hh}:${min}:${sec}`;
}

function computeTradeUnitPrice(tr: {
  side: "buy" | "sell";
  inAmountUi: number;
  outAmountUi: number;
  notionalUsd: number;
  effectivePriceUsd?: number;
}): number | null {
  if (
    typeof tr.effectivePriceUsd === "number" &&
    Number.isFinite(tr.effectivePriceUsd) &&
    tr.effectivePriceUsd > 0
  ) {
    return tr.effectivePriceUsd;
  }
  const tokenQty = tr.side === "buy" ? tr.outAmountUi : tr.inAmountUi;
  if (
    Number.isFinite(tr.notionalUsd) &&
    tr.notionalUsd > 0 &&
    Number.isFinite(tokenQty) &&
    tokenQty > 0
  ) {
    return tr.notionalUsd / tokenQty;
  }
  return null;
}

function formatLiveOrderStatus(
  status: LiveTradeRecord["confirmationStatus"],
  isVi: boolean
): string {
  if (status === "finalized" || status === "confirmed") {
    return isVi ? "Đã khớp" : "Confirmed";
  }
  if (status === "failed") {
    return isVi ? "Thất bại" : "Failed";
  }
  return isVi ? "Đang xác nhận" : "Confirming";
}

export function PortfolioPanel({
  pools,
  walletAddress,
  walletName,
  walletMode = null,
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
      "FillPriceUSD",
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
      (() => {
        const px = computeTradeUnitPrice(tr);
        return px !== null ? String(px) : "";
      })(),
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
      t("Đã xuất lịch sử lệnh ra tệp CSV", "Exported wallet order history to CSV")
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
      "FillPriceUSD",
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
      (() => {
        const px = computeTradeUnitPrice(tr);
        return px !== null ? String(px) : "";
      })(),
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
    const best = new Map<
      string,
      { address: string; reserveUsd: number; suspicious: boolean }
    >();
    for (const p of pools) {
      if (!p.baseMint || !p.address) continue;
      const suspicious = Boolean(p.suspiciousFlags && p.suspiciousFlags.length > 0);
      const reserveUsd = Number.isFinite(p.reserveUsd) ? p.reserveUsd : 0;
      const cur = best.get(p.baseMint);
      if (
        !cur ||
        (cur.suspicious && !suspicious) ||
        (cur.suspicious === suspicious && reserveUsd > cur.reserveUsd)
      ) {
        best.set(p.baseMint, { address: p.address, reserveUsd, suspicious });
      }
    }
    const map: Record<string, string> = {};
    for (const [mint, entry] of best.entries()) {
      map[mint] = entry.address;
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
        const safePool = sanitizePositionPoolAddress(
          pos.mint,
          pos.poolAddress,
          poolsByAddress
        );
        list.push({
          mint: pos.mint,
          poolAddress: safePool ?? poolAddressByMint[pos.mint],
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
          poolAddress: refPool?.address || poolAddressByMint[trackMint],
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
    const map = buildSafePoolPricesByMint(pools);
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

  const isWatchOnlyWallet = Boolean(walletAddress && walletMode === "watch");

  const handleRunAiSurgery = () => {
    if (sourceMode === "live" && isWatchOnlyWallet) {
      return;
    }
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
          ? ` · ${t("Lãi/Lỗ", "PnL")} ${formatSignedUsd(exec.trade.realizedPnlUsd)}`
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

  const isDemo = sourceMode === "demo";
  const showLiveEmptyState = sourceMode === "live" && !walletPortfolio;
  const isViewingWatchOnly = sourceMode === "live" && isWatchOnlyWallet;
  const disableRebalance = showLiveEmptyState || isViewingWatchOnly;
  const netPnlDisplay = formatPnlDisplay(
    snapshot.totalPnlUsd ?? 0,
    snapshot.totalPnlPct ?? 0
  );
  const realizedPnlDisplay = formatPnlDisplay(snapshot.realizedPnlUsd ?? 0);
  const liveToken2022Count =
    displayedToken2022Count > 0 ? displayedToken2022Count : snapshot.token2022Count;

  return (
    <div
      data-testid="portfolio-panel"
      className="@container flex h-full min-h-0 w-full flex-col overflow-hidden bg-surface-1 text-zinc-100"
    >
      {/* Top Header Bar */}
      <div className="flex min-h-9 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-1 px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <h2 className="truncate text-sm font-semibold tracking-tight text-zinc-100">
            {t("Danh mục", "Portfolio")}
          </h2>

          {/* Demo vs Wallet Segmented Switcher */}
          <div
            role="tablist"
            aria-label={t("Chọn nguồn ví", "Select wallet source")}
            className="inline-flex items-center gap-0.5 rounded-[var(--radius-control)] border border-border bg-surface-0 p-0.5 text-[11px]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={sourceMode === "demo"}
              data-testid="portfolio-mode-demo"
              onClick={() => setSourceMode("demo")}
              className={`rounded-[calc(var(--radius-control)-2px)] border px-2.5 py-0.5 transition-colors ${
                sourceMode === "demo"
                  ? "border-zinc-600 bg-surface-2 font-semibold text-zinc-50"
                  : "border-transparent font-medium text-zinc-400 hover:text-zinc-200"
              }`}
            >
              Demo
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={sourceMode === "live"}
              data-testid="portfolio-mode-live"
              onClick={() => setSourceMode("live")}
              className={`inline-flex items-center gap-1 rounded-[calc(var(--radius-control)-2px)] border px-2.5 py-0.5 transition-colors ${
                sourceMode === "live"
                  ? "border-zinc-600 bg-surface-2 font-semibold text-zinc-50"
                  : "border-transparent font-medium text-zinc-400 hover:text-zinc-200"
              }`}
            >
              {walletAddress ? (
                <>
                  {isWatchOnlyWallet && (
                    <span
                      className={`text-[10.5px] font-normal ${
                        sourceMode === "live" ? "text-zinc-400" : "text-zinc-500"
                      }`}
                    >
                      {t("Theo dõi", "Watch")} ·
                    </span>
                  )}
                  <span className="font-mono text-[11px]">
                    {shortenSolanaAddress(walletAddress)}
                  </span>
                </>
              ) : (
                <span>{t("Ví", "Wallet")}</span>
              )}
            </button>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            data-testid="portfolio-ai-surgery-btn"
            disabled={disableRebalance}
            title={
              isViewingWatchOnly
                ? t(
                    "Chỉ xem — chuyển sang Demo để mô phỏng tái cân bằng",
                    "Watch-only — switch to Demo to simulate rebalancing"
                  )
                : undefined
            }
            onClick={handleRunAiSurgery}
            className="inline-flex h-7 items-center rounded-[var(--radius-control)] border border-border bg-surface-2 px-2.5 text-[11px] font-medium text-zinc-200 transition-colors hover:border-zinc-500 hover:bg-surface-3 hover:text-white disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:border-border disabled:hover:bg-surface-2 disabled:hover:text-zinc-200"
          >
            {t("Tái cân bằng", "Rebalance")}
          </button>
        </div>
      </div>

      {/* Main Scrollable Body */}
      <div className="daneon-scroll min-h-0 flex-1 overflow-y-auto px-3 pt-2.5 pb-8">
        {showLiveEmptyState ? (
          <div className="flex h-full min-h-[280px] flex-col items-center justify-center gap-3 rounded-[var(--radius-panel)] border border-border bg-surface-0 p-6 text-center">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-border bg-surface-2 text-zinc-300">
              <Wallet className="h-4.5 w-4.5" aria-hidden="true" />
            </div>
            <div className="max-w-sm space-y-1">
              <h3 className="text-sm font-semibold text-zinc-100">
                {t("Chưa kết nối ví Solana", "No Solana wallet connected")}
              </h3>
              <p className="text-xs leading-relaxed text-zinc-400">
                {t(
                  "Kết nối Phantom / Solflare hoặc nhập địa chỉ theo dõi để xem tài sản on-chain.",
                  "Connect Phantom / Solflare or watch a Solana address to view on-chain balances."
                )}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <button
                type="button"
                onClick={onOpenWalletConnect}
                className="inline-flex h-8 items-center gap-1.5 rounded-[var(--radius-control)] bg-[#f4f4f5] px-3.5 text-xs font-semibold text-[#09090b] transition hover:bg-[#ffffff]"
              >
                <Wallet className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t("Kết nối ví", "Connect Wallet")}</span>
              </button>
              <button
                type="button"
                onClick={() => setSourceMode("demo")}
                className="inline-flex h-8 items-center gap-1.5 rounded-[var(--radius-control)] border border-border bg-surface-2 px-3 text-xs font-medium text-zinc-200 transition hover:border-zinc-500 hover:bg-surface-3"
              >
                <span>{t("Quay lại Demo", "Back to Demo")}</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="mx-auto flex w-full max-w-6xl flex-col gap-2.5 pb-8">
            {/* Row 1: 4 Overview KPI Cards */}
            <div
              data-testid="portfolio-kpi-grid"
              className="grid shrink-0 grid-cols-2 gap-2 @xl:grid-cols-4"
            >
              {/* KPI 1: Total Equity */}
              <div className="flex flex-col justify-between rounded-[var(--radius-panel)] border border-border bg-surface-0 px-3 py-2.5">
                <div className="whitespace-nowrap text-[11px] font-medium text-zinc-400">
                  {t("Tổng tài sản", "Total Equity")}
                </div>
                <div
                  data-testid="portfolio-kpi-equity"
                  className="mt-1 font-mono text-[15px] leading-tight font-semibold tabular-nums text-zinc-50"
                >
                  {formatUsdExact(snapshot.totalEquityUsd)}
                </div>
                <div
                  title={
                    isDemo
                      ? undefined
                      : `${snapshot.rows.length} ${t("tài sản", "assets")} · ${walletPortfolio?.rpcSource || "Mainnet RPC"}`
                  }
                  className="mt-1 truncate text-[11px] text-zinc-400"
                >
                  {isDemo
                    ? t(
                        `${snapshot.rows.length} tài sản`,
                        `${snapshot.rows.length} ${snapshot.rows.length === 1 ? "asset" : "assets"}`
                      )
                    : t(
                        `${snapshot.rows.length} tài sản · ${walletPortfolio?.rpcSource || "Mainnet RPC"}`,
                        `${snapshot.rows.length} ${snapshot.rows.length === 1 ? "asset" : "assets"} · ${walletPortfolio?.rpcSource || "Mainnet RPC"}`
                      )}
                </div>
              </div>

              {/* KPI 2: Net PnL (Simulated) or On-Chain Volatile Exposure (Live) */}
              <div className="flex flex-col justify-between rounded-[var(--radius-panel)] border border-border bg-surface-0 px-3 py-2.5">
                <div className="whitespace-nowrap text-[11px] font-medium text-zinc-400">
                  {isDemo
                    ? t("Lãi/Lỗ ròng", "Net PnL")
                    : t("Biến động", "Volatile")}
                </div>
                {isDemo ? (
                  <>
                    <div
                      data-testid="portfolio-kpi-pnl"
                      className={`mt-1 flex items-baseline gap-1 font-mono text-[15px] leading-tight font-semibold tabular-nums ${netPnlDisplay.toneClass}`}
                    >
                      <span>{netPnlDisplay.usdText}</span>
                      <span className="text-[11.5px] font-medium">
                        ({netPnlDisplay.pctText ?? "0.0%"})
                      </span>
                    </div>
                    <div
                      title={`${t("Vốn gốc:", "Baseline:")} ${formatUsdExact(snapshot.baselineUsdc ?? INITIAL_PAPER_USDC)} · ${t("Đã chốt:", "Realized:")} ${realizedPnlDisplay.usdText}`}
                      className="mt-1 truncate font-mono text-[11px] tabular-nums text-zinc-400"
                    >
                      {t("Vốn:", "Base:")}{" "}
                      {formatUsdExact(snapshot.baselineUsdc ?? INITIAL_PAPER_USDC)} ·{" "}
                      {t("Chốt:", "Realized:")} {realizedPnlDisplay.usdText}
                    </div>
                  </>
                ) : (
                  <>
                    <div className="mt-1 font-mono text-[15px] leading-tight font-semibold tabular-nums text-zinc-100">
                      {formatUsdCompact(snapshot.positionsValueUsd)}
                    </div>
                    <div
                      title={
                        liveToken2022Count > 0
                          ? `${snapshot.riskySharePct.toFixed(1)}% ${t("biến động", "volatile")} · ${liveToken2022Count.toLocaleString("en-US")} Token-2022`
                          : `${snapshot.riskySharePct.toFixed(1)}% ${t("biến động", "volatile")}`
                      }
                      className="mt-1 truncate text-[11px] text-zinc-400"
                    >
                      {liveToken2022Count > 0
                        ? `${snapshot.riskySharePct.toFixed(1)}% ${t("biến động", "volatile")} · ${liveToken2022Count.toLocaleString("en-US")} T22`
                        : `${snapshot.riskySharePct.toFixed(1)}% ${t("tổng tài sản", "of portfolio")}`}
                    </div>
                  </>
                )}
              </div>

              {/* KPI 3: Available USDC (Simulated) or Total Stablecoins (Live) */}
              <div className="flex flex-col justify-between rounded-[var(--radius-panel)] border border-border bg-surface-0 px-3 py-2.5">
                <div className="whitespace-nowrap text-[11px] font-medium text-zinc-400">
                  {isDemo
                    ? t("USDC khả dụng", "Available USDC")
                    : t("Stablecoins", "Stablecoins")}
                </div>
                <div
                  data-testid="portfolio-kpi-usdc"
                  className="mt-1 flex items-baseline gap-1 font-mono text-[15px] leading-tight font-semibold tabular-nums text-zinc-50"
                >
                  <span>
                    {formatUsdExact(
                      isDemo ? snapshot.availableUsdcUsd : snapshot.stableUsd
                    )}
                  </span>
                  <span className="text-[11.5px] font-medium text-zinc-400">
                    (
                    {(isDemo && snapshot.totalEquityUsd > 0
                      ? (snapshot.availableUsdcUsd / snapshot.totalEquityUsd) * 100
                      : snapshot.stablePct
                    ).toFixed(1)}
                    %)
                  </span>
                </div>
                <div className="mt-1 truncate text-[11px] text-zinc-400">
                  {isDemo
                    ? snapshot.stableUsd - snapshot.availableUsdcUsd > 0.01
                      ? t(
                          `Tổng Stablecoin: ${formatUsdExact(snapshot.stableUsd)}`,
                          `Total stables: ${formatUsdExact(snapshot.stableUsd)}`
                        )
                      : t("Sẵn sàng hoán đổi", "Ready to swap")
                    : t(
                        `${snapshot.stablePct.toFixed(1)}% dự phòng ổn định`,
                        `${snapshot.stablePct.toFixed(1)}% stable reserve`
                      )}
                </div>
              </div>

              {/* KPI 4: Concentration & Portfolio Risk */}
              <div className="flex flex-col justify-between rounded-[var(--radius-panel)] border border-border bg-surface-0 px-3 py-2.5">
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
                  className={`mt-1 truncate font-mono text-[15px] leading-tight font-semibold tabular-nums ${riskBadgeMeta.tone}`}
                >
                  {snapshot.rows.length === 0
                    ? t("Ví trống ($0)", "Empty Wallet ($0)")
                    : snapshot.topVolatileSymbol
                      ? `${snapshot.topVolatileSymbol} ${snapshot.topVolatileSharePct.toFixed(1)}%`
                      : t("100% Tiền mặt", "100% Cash")}
                </div>
                <div className="mt-1 truncate text-[11px] text-zinc-400">
                  {snapshot.rwaSharePct > 0
                    ? `Crypto ${pureCryptoSharePct.toFixed(1)}% · RWA ${snapshot.rwaSharePct.toFixed(1)}%`
                    : `Crypto ${pureCryptoSharePct.toFixed(1)}% · Stable ${snapshot.stablePct.toFixed(1)}%`}
                </div>
              </div>
            </div>

            {/* Row 2: Compact Single Allocation Bar Card */}
            <div
              data-testid="portfolio-allocation-bar"
              className="shrink-0 rounded-[var(--radius-panel)] border border-border bg-surface-0 px-3 py-2"
            >
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-zinc-100">
                  {t("Phân bổ tài sản", "Asset Allocation")}
                </span>
                <span
                  data-testid="portfolio-total-pct"
                  className="font-mono text-[11px] tabular-nums text-zinc-400"
                >
                  {totalPctSum.toFixed(1)}%
                </span>
              </div>

              {snapshot.rows.length === 0 ? (
                <div className="py-1 text-xs text-zinc-400">
                  {t("Chưa có tài sản nào.", "No holdings to display.")}
                </div>
              ) : (
                <>
                  <div className="flex h-2 w-full overflow-hidden rounded-full bg-surface-3">
                    {donutRows.map((row) => (
                      <div
                        key={
                          "tokenProgram" in row && row.tokenProgram
                            ? `${row.mint}:${row.tokenProgram}`
                            : row.mint
                        }
                        title={`${row.symbol}: ${row.weightPct.toFixed(1)}% (${formatUsdExact(row.valueUsd)})`}
                        style={{
                          width: `${Math.max(row.weightPct, 0)}%`,
                          backgroundColor: row.color,
                        }}
                        className="h-full transition-[width] duration-200"
                      />
                    ))}
                  </div>

                  <div
                    data-testid="portfolio-donut-legend"
                    className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px]"
                  >
                    {donutRows.map((row) => (
                      <div
                        key={
                          "tokenProgram" in row && row.tokenProgram
                            ? `${row.mint}:${row.tokenProgram}`
                            : row.mint
                        }
                        className="inline-flex items-center gap-1.5 font-mono tabular-nums"
                      >
                        <span
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{ backgroundColor: row.color }}
                          aria-hidden="true"
                        />
                        <span className="font-sans font-semibold text-zinc-100">
                          {row.symbol}
                        </span>
                        <span className="font-semibold text-zinc-200">
                          {row.weightPct.toFixed(1)}%
                        </span>
                        <span className="text-zinc-400">
                          (
                          {row.valueUsd >= 10_000
                            ? formatUsdCompact(row.valueUsd)
                            : formatUsdExact(row.valueUsd)}
                          )
                        </span>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>

            {/* Row 3: Assets Table */}
            <div
              data-testid="portfolio-positions-table"
              className="shrink-0 overflow-hidden rounded-[var(--radius-panel)] border border-border bg-surface-0"
            >
              <div className="flex items-center justify-between gap-2 border-b border-border bg-surface-2 px-3 py-1.5">
                <span className="text-xs font-semibold text-zinc-100">
                  {t("Tài sản", "Assets")} ({snapshot.rows.length})
                </span>
              </div>
              <div
                tabIndex={0}
                role="region"
                aria-label={t("Bảng tài sản", "Assets table")}
                className="overflow-x-auto daneon-scroll"
              >
                <table className="w-full border-collapse text-left font-mono text-[11px] tabular-nums">
                  <thead className="bg-surface-1 font-sans text-[10.5px] uppercase text-zinc-400">
                    <tr className="border-b border-border">
                      <th scope="col" className="whitespace-nowrap px-2.5 py-1.5 font-medium">
                        {t("Tài sản", "Asset")}
                      </th>
                      <th scope="col" className="whitespace-nowrap px-2 py-1.5 text-right font-medium">
                        {t("Số lượng", "Qty")}
                      </th>
                      {isDemo && (
                        <th scope="col" className="hidden whitespace-nowrap px-2 py-1.5 text-right font-medium @[640px]:table-cell">
                          {t("Giá vốn", "Avg Entry")}
                        </th>
                      )}
                      <th scope="col" className="whitespace-nowrap px-2 py-1.5 text-right font-medium">
                        {t("Giá trị", "Value")}
                      </th>
                      <th
                        scope="col"
                        className={`whitespace-nowrap px-2 py-1.5 text-right font-medium ${
                          isDemo ? "hidden @[540px]:table-cell" : "table-cell"
                        }`}
                      >
                        {t("Tỷ trọng", "Weight")}
                      </th>
                      {isDemo && (
                        <th scope="col" className="whitespace-nowrap px-2 py-1.5 text-right font-medium">
                          {t("Lãi/Lỗ", "PnL")}
                        </th>
                      )}
                      <th scope="col" className="whitespace-nowrap px-2.5 py-1.5 text-right font-medium">
                        {t("Thao tác", "Actions")}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {snapshot.rows.map((row) => {
                      const isSelling = sellingMint === row.mint;
                      const isStable =
                        row.group === "stable" || row.mint === PORTFOLIO_USDC_MINT;
                      const pnlVal = row.unrealizedPnlUsd;
                      const pnlPct = row.unrealizedPnlPct;
                      const rowPnl =
                        pnlVal !== null && !isStable
                          ? formatPnlDisplay(pnlVal, pnlPct ?? 0)
                          : null;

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
                          <td className="whitespace-nowrap px-2.5 py-1.5">
                            <div className="flex items-center gap-1.5">
                              <span
                                className="h-2.5 w-2.5 shrink-0 rounded-full"
                                style={{ backgroundColor: row.color }}
                                aria-hidden="true"
                              />
                              <span className="font-semibold text-zinc-100">
                                {row.symbol}
                              </span>
                              {row.tokenProgram === "token-2022" && (
                                <span
                                  title="Token-2022"
                                  className="rounded border border-amber-400/35 bg-amber-400/10 px-1 py-0.2 text-[9.5px] font-semibold text-amber-300"
                                >
                                  Token-2022
                                </span>
                              )}
                            </div>
                          </td>
                          <td
                            title={
                              Math.abs(row.amount) >= 1e6
                                ? row.amount.toLocaleString("en-US", {
                                    maximumFractionDigits: 8,
                                  })
                                : undefined
                            }
                            className="whitespace-nowrap px-2 py-1.5 text-right text-zinc-200"
                          >
                            {formatQtyAdaptive(row.amount)}
                          </td>
                          {isDemo && (
                            <td className="hidden whitespace-nowrap px-2 py-1.5 text-right text-zinc-400 @[640px]:table-cell">
                              {!isStable && row.avgEntryPriceUsd !== null
                                ? formatPositionPrice(row.avgEntryPriceUsd)
                                : "—"}
                            </td>
                          )}
                          <td className="whitespace-nowrap px-2 py-1.5 text-right font-semibold text-zinc-100">
                            <div>{formatUsdExact(row.valueUsd)}</div>
                            {isDemo && (
                              <div className="text-[10px] font-normal text-zinc-400 @[540px]:hidden">
                                {row.weightPct.toFixed(1)}%
                              </div>
                            )}
                          </td>
                          <td
                            className={`whitespace-nowrap px-2 py-1.5 text-right text-zinc-300 ${
                              isDemo ? "hidden @[540px]:table-cell" : "table-cell"
                            }`}
                          >
                            {row.weightPct.toFixed(1)}%
                          </td>
                          {isDemo && (
                            <td
                              className={`whitespace-nowrap px-2 py-1.5 text-right font-medium ${
                                rowPnl ? rowPnl.toneClass : "text-zinc-400"
                              }`}
                            >
                              {rowPnl
                                ? `${rowPnl.usdText} (${rowPnl.pctText ?? "0.0%"})`
                                : "—"}
                            </td>
                          )}
                          <td className="whitespace-nowrap px-2.5 py-1.5 text-right font-sans">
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
                                  className="inline-flex h-6 items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-2 px-1.5 text-[11px] font-medium text-zinc-200 transition-colors hover:border-zinc-500 hover:bg-surface-3 hover:text-white"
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

            {/* Row 3.5: Tracked Strategies */}
            {filteredStrategyRuns.length > 0 && (
              <div
                data-testid="portfolio-strategy-workflows"
                className="shrink-0 overflow-hidden rounded-[var(--radius-panel)] border border-border bg-surface-0"
              >
                <div className="flex items-center justify-between gap-2 border-b border-border bg-surface-2 px-3 py-1.5">
                  <span className="text-xs font-semibold text-zinc-100">
                    {t("Chiến lược", "Strategies")} ({filteredStrategyRuns.length})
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

                    let livePrice: number;
                    if (refPoolByAddr) {
                      livePrice =
                        livePricesByMint[refPoolByAddr.baseMint] ??
                        (refPoolByAddr.priceUsd > 0
                          ? refPoolByAddr.priceUsd
                          : run.entryPriceUsd);
                    } else if (
                      run.baseMint === PORTFOLIO_SOL_MINT ||
                      (isLstSymbol && entryMatchesSolSpot)
                    ) {
                      livePrice =
                        solLivePrice > 0 ? solLivePrice : run.entryPriceUsd;
                    } else if (refPoolByMint) {
                      livePrice =
                        livePricesByMint[refPoolByMint.baseMint] ??
                        (refPoolByMint.priceUsd > 0
                          ? refPoolByMint.priceUsd
                          : run.entryPriceUsd);
                    } else {
                      livePrice =
                        livePricesByMint[run.baseMint] ?? run.entryPriceUsd;
                    }

                    const liveStatus = computeStrategyRunLiveStatus(run, livePrice);
                    const linkedTargetNode = run.sourceGenUiNodeId
                      ? graphNodes.find((n) => n.id === run.sourceGenUiNodeId) ??
                        graphNodes.find(
                          (n) =>
                            n.kind === "execution-flow" &&
                            n.executionFlowConfig?.sourceGenUiNodeId === run.sourceGenUiNodeId
                        ) ??
                        null
                      : null;
                    const statusTone =
                      run.status === "completed"
                        ? "text-up"
                        : run.status === "halted_risk"
                          ? "text-down"
                          : "text-zinc-400";
                    const statusText =
                      run.status === "completed"
                        ? `${liveStatus.completedSteps}/${liveStatus.totalSteps}`
                        : run.status === "halted_risk"
                          ? t("Đã dừng", "Halted")
                          : run.status === "closed"
                            ? t("Đã đóng", "Closed")
                            : `${liveStatus.completedSteps}/${liveStatus.totalSteps}`;

                    const runTimeLabel = formatRunTime(run.createdAt, locale);
                    const localizedRunTitle = localizeGenUiTitle(
                      isVi ? run.titleVi || run.titleEn : run.titleEn || run.titleVi,
                      locale
                    );

                    return (
                      <div
                        key={run.id}
                        data-testid={`portfolio-workflow-run-${run.id}`}
                        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[11.5px]"
                      >
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          {linkedTargetNode ? (
                            <button
                              type="button"
                              onClick={() => requestFocusNode(linkedTargetNode.id)}
                              title={t("Mở lại tab chiến lược", "Open strategy tab")}
                              className="truncate text-left font-medium text-zinc-100 transition-colors hover:text-white hover:underline"
                            >
                              {localizedRunTitle}
                            </button>
                          ) : (
                            <span className="truncate font-medium text-zinc-100">
                              {localizedRunTitle}
                            </span>
                          )}
                          {runTimeLabel && (
                            <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-zinc-500">
                              {runTimeLabel}
                            </span>
                          )}
                          <span className={`font-mono text-[11px] font-medium tabular-nums ${statusTone}`}>
                            {statusText}
                          </span>
                          {liveStatus.rangeState !== "none" && (
                            <span
                              className={`font-mono text-[11px] ${
                                liveStatus.rangeState === "in_range"
                                  ? "text-up"
                                  : "text-amber-300"
                              }`}
                            >
                              ·{" "}
                              {liveStatus.rangeState === "in_range"
                                ? t("Trong khung", "In range")
                                : t("Ngoài khung", "Out of range")}
                              {run.lowerPriceUsd && run.upperPriceUsd
                                ? ` (${formatTokenPrice(run.lowerPriceUsd)}–${formatTokenPrice(run.upperPriceUsd)})`
                                : ""}
                            </span>
                          )}
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          <span
                            data-testid={`portfolio-workflow-price-${run.id}`}
                            className="font-mono text-[11.5px] font-semibold tabular-nums text-zinc-100"
                          >
                            {formatUsdExact(run.capitalUsd)}
                          </span>
                          {linkedTargetNode && (
                            <button
                              type="button"
                              onClick={() => requestFocusNode(linkedTargetNode.id)}
                              className="inline-flex h-6 items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-2 px-2 text-[11px] font-medium text-zinc-200 transition-colors hover:border-zinc-500 hover:bg-surface-3 hover:text-white"
                            >
                              <span>{t("Mở", "Open")}</span>
                              <ArrowRight className="h-3 w-3" aria-hidden="true" />
                            </button>
                          )}
                          {run.status !== "closed" ? (
                            <button
                              type="button"
                              onClick={() => closeStrategyRun(run.id)}
                              className="inline-flex h-6 items-center rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 text-[11px] font-medium text-zinc-400 transition-colors hover:border-zinc-500 hover:text-zinc-100"
                            >
                              {t("Đóng", "Close")}
                            </button>
                          ) : (
                            <button
                              type="button"
                              aria-label={t("Xóa chiến lược", "Remove strategy")}
                              onClick={() => removeStrategyRun(run.id)}
                              className="inline-flex h-6 w-6 items-center justify-center rounded-[var(--radius-control)] border border-border bg-surface-1 text-zinc-400 hover:border-zinc-500 hover:text-zinc-100"
                            >
                              <X className="h-3 w-3" aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Row 4: History */}
            <div
              data-testid="portfolio-order-history"
              className="shrink-0 overflow-hidden rounded-[var(--radius-panel)] border border-border bg-surface-0"
            >
              <div className="flex items-center justify-between gap-2 border-b border-border bg-surface-2 px-3 py-1.5">
                <span className="text-xs font-semibold text-zinc-100">
                  {t("Lịch sử", "History")}
                  {sourceMode === "demo"
                    ? ` (${paperWallet.trades.length})`
                    : filteredLiveTrades.length > 0
                      ? ` (${filteredLiveTrades.length})`
                      : ""}
                </span>
                {sourceMode === "demo" ? (
                  <div className="flex items-center gap-2">
                    {paperWallet.trades.length > 0 && (
                      <button
                        type="button"
                        data-testid="portfolio-export-csv-btn"
                        onClick={handleExportOrdersCsv}
                        className="inline-flex h-6 items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 text-[11px] font-medium text-zinc-300 transition-colors hover:border-zinc-500 hover:text-white"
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
                        className="inline-flex h-6 items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 text-[11px] font-medium text-zinc-300 transition-colors hover:border-zinc-500 hover:text-white"
                      >
                        <Download className="h-3 w-3" aria-hidden="true" />
                        <span>CSV</span>
                      </button>
                    )}
                    {walletAddress && filteredLiveTrades.length > 0 && (
                      <a
                        href={`https://solscan.io/account/${walletAddress}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-zinc-300 hover:text-white hover:underline"
                      >
                        <span>Solscan</span>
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
                              {t("Lệnh", "Side")}
                            </th>
                            <th scope="col" className="whitespace-nowrap px-2 py-2 font-medium">
                              {t("Chi tiết", "Details")}
                            </th>
                            <th scope="col" className="whitespace-nowrap px-2 py-2 text-right font-medium">
                              {t("Giá khớp", "Fill Price")}
                            </th>
                            <th scope="col" className="whitespace-nowrap px-2 py-2 text-right font-medium">
                              {t("Giá trị", "Value")}
                            </th>
                            <th scope="col" className="hidden whitespace-nowrap px-2 py-2 font-medium @[640px]:table-cell">
                              {t("Trạng thái", "Status")}
                            </th>
                            <th scope="col" className="whitespace-nowrap px-2.5 py-2 text-right font-medium">
                              {t("Giao dịch", "Tx")}
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border">
                          {filteredLiveTrades.slice(0, 20).map((tr: LiveTradeRecord) => {
                            const unitPrice = computeTradeUnitPrice(tr);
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
                                <td className="whitespace-nowrap px-2 py-2 text-right text-zinc-300">
                                  {unitPrice !== null ? formatPositionPrice(unitPrice) : "—"}
                                </td>
                                <td className="whitespace-nowrap px-2 py-2 text-right text-zinc-100">
                                  {formatUsdExact(tr.notionalUsd)}
                                </td>
                                <td className="hidden whitespace-nowrap px-2 py-2 font-sans @[640px]:table-cell">
                                  <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${statusTone}`}>
                                    {formatLiveOrderStatus(tr.confirmationStatus, isVi)}
                                  </span>
                                </td>
                                <td className="whitespace-nowrap px-2.5 py-2 text-right">
                                  <a
                                    href={`https://solscan.io/tx/${tr.signature}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 font-mono text-zinc-300 hover:text-white hover:underline"
                                  >
                                    <span>{shortenSolanaAddress(tr.signature)}</span>
                                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                                  </a>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                  {filteredLiveTrades.length === 0 && (
                    <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-3 text-xs text-zinc-400">
                      <span>
                        {t(
                          "Chưa có lệnh nào trong phiên này.",
                          "No orders signed in this session yet."
                        )}
                      </span>
                      {walletAddress && (
                        <a
                          href={`https://solscan.io/account/${walletAddress}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border border-border bg-surface-2 px-2.5 py-1 text-[11px] font-medium text-zinc-200 transition-colors hover:border-zinc-500 hover:bg-surface-3 hover:text-white"
                        >
                          <span>
                            {t(
                              "Xem lịch sử trên Solscan",
                              "View history on Solscan"
                            )}
                          </span>
                          <ExternalLink className="h-3 w-3" aria-hidden="true" />
                        </a>
                      )}
                    </div>
                  )}
                </div>
              ) : paperWallet.trades.length === 0 ? (
                <div className="px-3 py-5 text-center text-xs text-zinc-400">
                  {t(
                    "Chưa có lệnh nào.",
                    "No orders yet."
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
                        <th scope="col" className="whitespace-nowrap px-2.5 py-1.5 font-medium">
                          {t("Thời gian", "Time")}
                        </th>
                        <th scope="col" className="whitespace-nowrap px-2 py-1.5 font-medium">
                          {t("Lệnh", "Side")}
                        </th>
                        <th scope="col" className="whitespace-nowrap px-2 py-1.5 font-medium">
                          {t("Chi tiết", "Details")}
                        </th>
                        <th scope="col" className="whitespace-nowrap px-2 py-1.5 text-right font-medium">
                          {t("Giá khớp", "Fill Price")}
                        </th>
                        <th scope="col" className="whitespace-nowrap px-2 py-1.5 text-right font-medium">
                          {t("Giá trị", "Value")}
                        </th>
                        <th scope="col" className="whitespace-nowrap px-2.5 py-1.5 text-right font-medium">
                          {t("Trạng thái", "Status")}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {paperWallet.trades.slice(0, 20).map((tr: PaperTradeRecord) => {
                        const isExpanded = expandedTradeId === tr.id;
                        const unitPrice = computeTradeUnitPrice(tr);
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
                              "Nhấn để xem chi tiết biên lai lệnh",
                              "Click to toggle order receipt details"
                            )}
                            className="cursor-pointer transition-colors hover:bg-surface-2/60"
                          >
                            <td className="whitespace-nowrap px-2.5 py-1.5 text-zinc-400">
                              {formatOrderTime(tr.timestamp, locale)}
                            </td>
                            <td className="whitespace-nowrap px-2 py-1.5 font-sans">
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
                            <td className="whitespace-nowrap px-2 py-1.5 text-zinc-200">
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
                                <div className="mt-1 font-sans text-[10.5px] text-zinc-400">
                                  {routeStr} · {t("Trượt giá", "Impact")}{" "}
                                  {tr.priceImpactPct.toFixed(2)}%
                                  {tr.mainnetSlot !== null
                                    ? ` · Slot #${tr.mainnetSlot.toLocaleString("en-US")}`
                                    : ""}
                                  {tr.unitsConsumed !== null
                                    ? ` · ${tr.unitsConsumed.toLocaleString("en-US")} CU`
                                    : ""}
                                </div>
                              )}
                            </td>
                            <td className="whitespace-nowrap px-2 py-1.5 text-right text-zinc-300">
                              {unitPrice !== null ? formatPositionPrice(unitPrice) : "—"}
                            </td>
                            <td className="whitespace-nowrap px-2 py-1.5 text-right text-zinc-100">
                              <div>{formatUsdExact(tr.notionalUsd)}</div>
                              {typeof tr.realizedPnlUsd === "number" && (() => {
                                const trPnl = formatPnlDisplay(tr.realizedPnlUsd);
                                return (
                                  <div className={`text-[10px] ${trPnl.toneClass}`}>
                                    {t("Lãi/Lỗ", "PnL")} {trPnl.usdText}
                                  </div>
                                );
                              })()}
                            </td>
                            <td className="whitespace-nowrap px-2.5 py-1.5 text-right font-sans">
                              <span className="rounded border border-up/35 bg-up/10 px-1.5 py-0.5 text-[10px] font-semibold text-up">
                                {t("Đã khớp", "Filled")}
                              </span>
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
