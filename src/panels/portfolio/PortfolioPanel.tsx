"use client";

import { describeDemoReceipt } from "@/lib/demo/receipt";

import { hasUsdcFill, receiptMismatch } from "@/lib/swap-confirmation";
import { exportOrdersCsv } from "@/lib/orders-csv";
import { canSignMainnet } from "@/lib/execution-policy";

import { Fragment, useMemo, useRef, useState } from "react";
import { VersionedTransaction } from "@solana/web3.js";
import {
  AlertTriangle,
  ArrowRight,
  BarChart2,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Download,
  ExternalLink,
  Loader2,
  RotateCcw,
  ShieldCheck,
  Wallet,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { CoinIcon, unwrapCanonicalMint } from "@/components/ui/CoinIcon";
import {
  formatSignedPct,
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
  isCurrentDemoWallet,
  rawAmountToUi,
  sanitizePositionPoolAddress,
  type PaperTradeRecord,
} from "@/lib/paper-wallet";
import { clmmReceiptMints } from "@/lib/wallet-ledger";
import { KNOWN_MINT_DECIMALS } from "@/lib/solana-assets";
import type { JupiterLiveQuote } from "@/lib/solana-onchain";
import { verifiedSimulationOutput, type JupiterSimulateResponse } from "@/lib/jupiter-simulate";
import { matchesExactIn } from "@/lib/swap-intent";
import { exactAmountUi, uiAmountToRawString } from "@/lib/swap-utils";
import {
  PORTFOLIO_SOL_MINT,
  PORTFOLIO_USDC_MINT,
  buildDemoPortfolioAnalytics,
  buildLivePortfolioAnalytics,
  demoPriceSources,
  type PortfolioPositionRow,
} from "@/lib/portfolio-analytics";
import {
  buildWalletSurgeryPrompt,
  shortenSolanaAddress,
  type SolanaInjectedProvider,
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
  walletProvider?: SolanaInjectedProvider | null;
  walletPortfolio: SolanaWalletPortfolio | null;
  onOpenWalletConnect: () => void;
  onOpenPoolChart: (poolAddress: string, symbol: string) => void;
  onRunAiPrompt: (prompt: string) => void;
}

function formatUsdExact(val: number): string {
  if (!Number.isFinite(val)) return "$0.00";
  if (val !== 0 && Math.abs(val) < 0.01) {
    return "$" + val.toLocaleString("en-US", { maximumFractionDigits: 6 });
  }
  const safeVal = val;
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

function formatPnlDisplay(
  pnlUsd: number,
  pnlPct?: number | null
): { usdText: string; pctText: string | null; toneClass: string } {
  if (!Number.isFinite(pnlUsd)) return { usdText: "—", pctText: null, toneClass: "text-zinc-400" };
  if (pnlUsd === 0) {
    return {
      usdText: "$0.00",
      pctText: pnlPct !== undefined && pnlPct !== null ? "0.0%" : null,
      toneClass: "text-zinc-400",
    };
  }
  return {
    usdText: formatSignedUsd(pnlUsd),
    pctText:
      pnlPct !== undefined && pnlPct !== null
        ? formatSignedPct(pnlPct)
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

function formatOrderTimeCompact(iso: string, locale: "vi" | "en"): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const pad = (n: number) => String(n).padStart(2, "0");
  const dd = pad(d.getDate());
  const mm = pad(d.getMonth() + 1);
  const hh = pad(d.getHours());
  const min = pad(d.getMinutes());
  const datePart = locale === "vi" ? `${dd}/${mm}` : `${mm}/${dd}`;
  return `${datePart} ${hh}:${min}`;
}

const DONUT_RADIUS = 58;
const DONUT_CIRCUMFERENCE = 2 * Math.PI * DONUT_RADIUS;
const HISTORY_INITIAL_VISIBLE = 8;
const HISTORY_MAX_VISIBLE = 20;

function computeTradeUnitPrice(tr: {
  demoReceipt?: PaperTradeRecord["demoReceipt"];
  side: PaperTradeRecord["side"];
  inAmountUi: number;
  outAmountUi: number;
  notionalUsd: number;
  effectivePriceUsd?: number;
}): number | null {
  if (tr.demoReceipt) return null;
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
  if (status === "finalized") return isVi ? "Đã hoàn tất" : "Finalized";
  if (status === "confirmed") return isVi ? "Đã xác nhận" : "Confirmed";
  if (status === "expired") return isVi ? "Hết hạn, kiểm tra ví" : "Expired, check wallet";
  if (status === "failed") {
    return isVi ? "Thất bại" : "Failed";
  }
  return isVi ? "Đang xác nhận" : "Confirming";
}

const LIVE_CONFIRM_MAX_ATTEMPTS = 15;
const LIVE_CONFIRM_POLL_INTERVAL_MS = 2_000;
const HIGH_PRICE_IMPACT_CONFIRM_PCT = 3;

function createLivePortfolioTradeMeta(): { id: string; timestamp: string } {
  const now = Date.now();
  return {
    id: `live_portfolio_sell_${now.toString(36)}`,
    timestamp: new Date(now).toISOString(),
  };
}

export function PortfolioPanel({
  pools,
  walletAddress,
  walletName,
  walletMode = null,
  walletProvider = null,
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
  async function editRun(action: "close" | "remove", id: string) {
    const saved = await (action === "close" ? closeStrategyRun(id) : removeStrategyRun(id));
    if (!saved) toast.error(t("Chưa lưu thay đổi. Hãy tải lại danh sách chiến lược.",
      "Changes were not saved. Reload the strategy list."));
  }
  const setPaperWallet = useWorkbenchStore((s) => s.setPaperWallet);
  const recordLiveTrade = useWorkbenchStore((s) => s.recordLiveTrade);
  const requestWalletRefresh = useWorkbenchStore((s) => s.requestWalletRefresh);

  const demoSellPending = useRef(false);
  const [sellingMint, setSellingMint] = useState<string | null>(null);
  const [rebalancingLive, setRebalancingLive] = useState(false);
  const [showLiveRebalanceBar, setShowLiveRebalanceBar] = useState(false);
  const [expandedAssetKey, setExpandedAssetKey] = useState<string | null>(null);
  const [expandedStrategyId, setExpandedStrategyId] = useState<string | null>(null);
  const [expandedTradeId, setExpandedTradeId] = useState<string | null>(null);
  const [hoveredDonutKey, setHoveredDonutKey] = useState<string | null>(null);
  const [showAllHistory, setShowAllHistory] = useState(false);

  // Derive Portfolio source strictly from global Topbar tradingMode
  const sourceMode: "demo" | "live" = tradingMode === "real" ? "live" : "demo";

  const filteredLiveTrades = useMemo(() => {
    if (!walletAddress) return [];
    // Strictly scope live trade history to the active wallet address (never leak another wallet's swaps)
    return liveTrades.filter((tr) => tr.walletAddress === walletAddress);
  }, [liveTrades, walletAddress]);

  const filteredStrategyRuns = useMemo(() => {
    const targetMode = sourceMode === "live" ? "real" : "demo";
    return strategyRuns.filter((r) => r.tradingMode === targetMode &&
      (targetMode === "demo" || (!!walletAddress && r.walletAddress === walletAddress)));
  }, [strategyRuns, sourceMode, walletAddress]);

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
      "AmountSource",
      "SpentRaw",
      "ReceivedRaw",
      "NetworkFeeLamports",
      "OrderCheck",
      "FillPriceUSDC",
      "NotionalUSDC",
      "QuotedImpactPct",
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
      tr.receipt ? "on-chain" : "quote",
      tr.receipt?.spentRaw ?? "",
      tr.receipt?.receivedRaw ?? "",
      String(tr.receipt?.feeLamports ?? ""),
      receiptMismatch(tr) ? "mismatch" : tr.receipt && tr.messageHash ? "matched" : "unverified",
      hasUsdcFill(tr) ? String(computeTradeUnitPrice(tr) ?? "") : "",
      hasUsdcFill(tr) ? tr.notionalUsd.toFixed(2) : "",
      tr.priceImpactPct.toFixed(4),
      tr.routeLabels.join(" -> "),
      tr.confirmationStatus,
      tr.mainnetSlot !== null ? String(tr.mainnetSlot) : "",
      tr.unitsConsumed !== null ? String(tr.unitsConsumed) : "",
      tr.signature,
    ]);
    const csv = exportOrdersCsv(header, rows);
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
      "InventoryChanges",
    ];
    const rows = paperWallet.trades.map((tr) => [
      tr.timestamp,
      tr.demoReceipt ? "DEFI" : tr.inSymbol !== "USDC" && tr.outSymbol !== "USDC" ? "SWAP" : tr.side.toUpperCase(),
      tr.demoReceipt ? "" : String(tr.inAmountUi),
      tr.demoReceipt ? "" : tr.inSymbol,
      tr.demoReceipt ? "" : String(tr.outAmountUi),
      tr.demoReceipt ? "" : tr.outSymbol,
      (() => {
        const px = computeTradeUnitPrice(tr);
        return px !== null ? String(px) : "";
      })(),
      tr.notionalUsd.toFixed(6),
      typeof tr.realizedPnlUsd === "number" ? tr.realizedPnlUsd.toFixed(6) : "",
      tr.demoReceipt ? "" : tr.priceImpactPct.toFixed(4),
      tr.routeLabels.join(" -> "),
      tr.mainnetSlot !== null ? String(tr.mainnetSlot) : "",
      tr.unitsConsumed !== null ? String(tr.unitsConsumed) : "",
      tr.demoReceipt ? describeDemoReceipt(tr.demoReceipt, false) : "",
    ]);
    const csv = exportOrdersCsv(header, rows);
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
      { address: string; reserveUsd: number }
    >();
    for (const p of pools) {
      if (!p.baseMint || !p.address || p.suspiciousFlags?.length) continue;
      const reserveUsd = Number.isFinite(p.reserveUsd) ? p.reserveUsd : 0;
      const cur = best.get(p.baseMint);
      if (!cur || reserveUsd > cur.reserveUsd) {
        best.set(p.baseMint, { address: p.address, reserveUsd });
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
    for (const pos of demoPriceSources(paperWallet.positions)) {
      if (!seen.has(pos.mint)) {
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
      if (refPool && (refPool.baseMint !== run.baseMint || refPool.suspiciousFlags?.length)) continue;
      const trackMint = run.baseMint;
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
  const canSignLiveWallet = Boolean(
    canSignMainnet("portfolio", "jupiter") && sourceMode === "live" &&
      walletAddress &&
      !isWatchOnlyWallet &&
      walletProvider?.signAndSendTransaction
  );

  // Computes concrete overweight volatile legs to trim into USDC during a 1-click Live Rebalance
  const liveRebalanceLegs = useMemo(() => {
    if (!canSignLiveWallet || snapshot.partial || snapshot.defiDebtUsd) return [];
    const legs: Array<{
      row: PortfolioPositionRow;
      trimFraction: number;
      trimAmount: number;
      trimUsd: number;
    }> = [];
    for (const row of snapshot.rows) {
      if (
        row.isDefiPosition || row.mint === PORTFOLIO_USDC_MINT ||
        row.group === "stable" ||
        row.group === "rwa" ||
        row.valueUsd < 5
      ) {
        continue;
      }
      // Trim 25% of overweight risky positions (leaving a 0.05 SOL gas reserve if native SOL)
      let trimAmount = row.amount * 0.25;
      if (row.mint === PORTFOLIO_SOL_MINT) {
        trimAmount = Math.max(0, Math.min(trimAmount, row.amount - 0.05));
      }
      const trimUsd = row.amount > 0 ? (trimAmount / row.amount) * row.valueUsd : 0;
      if (trimAmount > 0 && trimUsd >= 2) {
        legs.push({
          row,
          trimFraction: 0.25,
          trimAmount,
          trimUsd,
        });
      }
      if (legs.length >= 3) break;
    }
    return legs;
  }, [canSignLiveWallet, snapshot.rows, snapshot.partial, snapshot.defiDebtUsd]);

  const executeLiveJupiterSell = async (
    row: PortfolioPositionRow,
    sellAmountUi: number
  ): Promise<{
    ok: boolean;
    confirmed?: boolean;
    submitted?: boolean;
    cancelled?: boolean;
    signature?: string;
    usdcOutUi?: number;
    error?: string;
  }> => {
    if (row.isDefiPosition) return { ok: false, error: t("Tài sản đang khóa", "Position is locked") };
    if (!canSignMainnet("portfolio", "jupiter")) return { ok: false, error: t("Hãy mở Swap để xem báo giá trước khi bán.", "Open Swap to review an exit quote.") };
    if (!walletAddress || !walletProvider?.signAndSendTransaction) {
      return {
        ok: false,
        confirmed: false,
        error: t("Chưa kết nối ví Solana để ký", "Connect a Solana wallet to sign"),
      };
    }

    // Resolve authoritative token decimals (known registry -> on-chain holding decimals -> /api/solana-intel)
    let decimals: number | null =
      KNOWN_MINT_DECIMALS[row.mint] !== undefined
        ? KNOWN_MINT_DECIMALS[row.mint]
        : Number.isInteger(row.decimals) && row.decimals >= 0 && row.decimals <= 18
          ? row.decimals
          : null;
    if (decimals === null) {
      try {
        const intelRes = await fetch(
          `/api/solana-intel?mint=${encodeURIComponent(row.mint)}`
        );
        if (intelRes.ok) {
          const intelJson = (await intelRes.json().catch(() => ({}))) as {
            onChain?: { decimals?: number | null } | null;
          };
          const fetchedDec = intelJson.onChain?.decimals;
          if (
            typeof fetchedDec === "number" &&
            Number.isInteger(fetchedDec) &&
            fetchedDec >= 0 &&
            fetchedDec <= 18
          ) {
            decimals = fetchedDec;
          }
        }
      } catch {
        // Fall through to explicit error guard below
      }
    }
    if (decimals === null) {
      return {
        ok: false,
        confirmed: false,
        error: t(
          `Không xác định được số thập phân (decimals) của ${row.symbol} — đã chặn ký để bảo vệ ví`,
          `Unable to resolve authoritative token decimals for ${row.symbol} — signing blocked`
        ),
      };
    }

    const safeAmountUi =
      row.mint === PORTFOLIO_SOL_MINT
        ? Math.max(0, Math.min(sellAmountUi, row.amount - 0.02))
        : Math.min(sellAmountUi, row.amount);
    const amountRaw = uiAmountToRawString(safeAmountUi, decimals);
    if (!amountRaw || amountRaw === "0") {
      return {
        ok: false,
        confirmed: false,
        error: t(
          "Số lượng khả dụng quá nhỏ (cần giữ lại SOL làm phí gas)",
          "Available quantity too small (keep SOL reserve for gas)"
        ),
      };
    }

    const slippageBps = 75;

    // MEDIUM-2: Fetch live Jupiter quote FIRST for exact output preview, high-impact gate, & TOCTOU drift protection
    const quoteParams = new URLSearchParams({
      inputMint: row.mint,
      outputMint: PORTFOLIO_USDC_MINT,
      amountRaw,
      slippageBps: String(slippageBps),
      inputDecimals: String(decimals),
      outputDecimals: "6",
    });
    const quoteRes = await fetch(`/api/jupiter-quote?${quoteParams.toString()}`);
    const quoteJson = (await quoteRes.json().catch(() => ({}))) as {
      quote?: {
        outAmount?: string;
        outAmountUi?: number | null;
        priceImpactPct?: number;
        dexLabels?: string[];
        routePlan?: Array<{ dexLabel?: string }>;
      } | null;
      error?: string;
    };
    const liveQuote = quoteJson.quote;
    const quoteOutAmountRaw =
      typeof liveQuote?.outAmount === "string" && /^\d+$/.test(liveQuote.outAmount)
        ? liveQuote.outAmount
        : undefined;
    if (!quoteRes.ok || !quoteOutAmountRaw || BigInt(quoteOutAmountRaw) <= BigInt(0)) {
      return {
        ok: false,
        confirmed: false,
        error:
          quoteJson.error ||
          t(
            `Không lấy được báo giá Jupiter trực tiếp cho ${row.symbol}`,
            `Unable to fetch live Jupiter quote for ${row.symbol}`
          ),
      };
    }

    const quoteOutUsdcUi =
      typeof liveQuote?.outAmountUi === "number" &&
      Number.isFinite(liveQuote.outAmountUi) &&
      liveQuote.outAmountUi > 0
        ? liveQuote.outAmountUi
        : rawAmountToUi(quoteOutAmountRaw, 6);
    const quoteImpactPct =
      typeof liveQuote?.priceImpactPct === "number" &&
      Number.isFinite(liveQuote.priceImpactPct)
        ? liveQuote.priceImpactPct
        : 0;
    const quoteRouteLabels =
      Array.isArray(liveQuote?.dexLabels) && liveQuote.dexLabels.length > 0
        ? liveQuote.dexLabels
        : Array.isArray(liveQuote?.routePlan)
          ? liveQuote.routePlan
              .map((hop) => hop?.dexLabel?.trim())
              .filter((lbl): lbl is string => Boolean(lbl))
          : [];

    let highImpactConfirmed = false;
    if (quoteImpactPct > HIGH_PRICE_IMPACT_CONFIRM_PCT) {
      const routeLine =
        quoteRouteLabels.length > 0
          ? `\n${t("Tuyến", "Route")}: ${quoteRouteLabels.slice(0, 3).join(" → ")}`
          : "";
      const confirmPrompt = isVi
        ? `⚠ Cảnh báo trượt giá cao (${quoteImpactPct.toFixed(2)}%)\n\nBán: ${formatQtyAdaptive(safeAmountUi)} ${row.symbol}\nƯớc tính nhận: ~${formatUsdExact(quoteOutUsdcUi)} USDC${routeLine}\n\nBạn có chắc chắn muốn tiếp tục ký giao dịch trên Solana Mainnet?`
        : `⚠ High Price Impact Warning (${quoteImpactPct.toFixed(2)}%)\n\nSell: ${formatQtyAdaptive(safeAmountUi)} ${row.symbol}\nEstimated Output: ~${formatUsdExact(quoteOutUsdcUi)} USDC${routeLine}\n\nProceed to sign this transaction on Solana Mainnet?`;
      if (typeof window !== "undefined" && !window.confirm(confirmPrompt)) {
        return {
          ok: false,
          confirmed: false,
          cancelled: true,
          error: t(
            `Đã hủy bán ${row.symbol} do trượt giá cao (${quoteImpactPct.toFixed(2)}%)`,
            `Cancelled ${row.symbol} sell due to high price impact (${quoteImpactPct.toFixed(2)}%)`
          ),
        };
      }
      highImpactConfirmed = true;
    }

    const res = await fetch("/api/jupiter-swap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        inputMint: row.mint,
        outputMint: PORTFOLIO_USDC_MINT,
        amountRaw,
        slippageBps,
        userPublicKey: walletAddress,
        outputSymbol: "USDC",
        expectedOutAmountRaw: quoteOutAmountRaw,
      }),
    });
    const data = (await res.json()) as {
      swapTransaction?: string;
      lastValidBlockHeight?: number | null;
      outAmount?: string;
      priceImpactPct?: number;
      routeLabels?: string[];
      simulation?: {
        slot?: number | null;
        unitsConsumed?: number | null;
      } | null;
      error?: string;
    };
    if (!res.ok || !data.swapTransaction) {
      return {
        ok: false,
        confirmed: false,
        error: data.error || `Jupiter swap builder returned HTTP ${res.status}`,
      };
    }

    // Secondary high-impact gate if swap builder impact jumped above 3% after quote
    const swapImpactPct =
      typeof data.priceImpactPct === "number" && Number.isFinite(data.priceImpactPct)
        ? data.priceImpactPct
        : quoteImpactPct;
    const swapOutUsdcUi =
      typeof data.outAmount === "string" && /^\d+$/.test(data.outAmount)
        ? rawAmountToUi(data.outAmount, 6)
        : quoteOutUsdcUi;
    if (!highImpactConfirmed && swapImpactPct > HIGH_PRICE_IMPACT_CONFIRM_PCT) {
      const confirmPrompt = isVi
        ? `⚠ Trượt giá thực tế tăng lên ${swapImpactPct.toFixed(2)}%\n\nBán: ${formatQtyAdaptive(safeAmountUi)} ${row.symbol}\nƯớc tính nhận: ~${formatUsdExact(swapOutUsdcUi)} USDC\n\nTiếp tục ký trên ví thật?`
        : `⚠ Live Price Impact Increased to ${swapImpactPct.toFixed(2)}%\n\nSell: ${formatQtyAdaptive(safeAmountUi)} ${row.symbol}\nEstimated Output: ~${formatUsdExact(swapOutUsdcUi)} USDC\n\nProceed to sign in wallet?`;
      if (typeof window !== "undefined" && !window.confirm(confirmPrompt)) {
        return {
          ok: false,
          confirmed: false,
          cancelled: true,
          error: t(
            `Đã hủy bán ${row.symbol} do trượt giá cao (${swapImpactPct.toFixed(2)}%)`,
            `Cancelled ${row.symbol} sell due to high price impact (${swapImpactPct.toFixed(2)}%)`
          ),
        };
      }
    }

    // Client-side TOCTOU quote drift verification in addition to server-side check
    if (
      typeof data.outAmount === "string" &&
      /^\d+$/.test(data.outAmount) &&
      BigInt(data.outAmount) > BigInt(0)
    ) {
      const expectedBig = BigInt(quoteOutAmountRaw);
      const liveBig = BigInt(data.outAmount);
      const maxDriftBps = slippageBps + 50;
      if (
        liveBig < expectedBig &&
        (expectedBig - liveBig) * BigInt(10_000) > expectedBig * BigInt(maxDriftBps)
      ) {
        return {
          ok: false,
          confirmed: false,
          error: t(
            `Báo giá thực tế cho ${row.symbol} vừa trượt vượt ngưỡng cho phép — đã chặn ký để bảo vệ ví`,
            `Live Jupiter output for ${row.symbol} drifted beyond tolerance — signing blocked`
          ),
        };
      }
    }

    const binStr = atob(data.swapTransaction);
    const txBytes = new Uint8Array(binStr.length);
    for (let i = 0; i < binStr.length; i += 1) {
      txBytes[i] = binStr.charCodeAt(i);
    }
    const versionedTx = VersionedTransaction.deserialize(txBytes);
    const signed = await walletProvider.signAndSendTransaction(versionedTx);
    const signature =
      typeof signed === "string"
        ? signed
        : signed && typeof signed === "object" && "signature" in signed
          ? String(signed.signature)
          : "";
    if (!signature) {
      return {
        ok: false,
        confirmed: false,
        error: t("Ví không trả về chữ ký giao dịch", "Wallet did not return signature"),
      };
    }

    let confirmationStatus:
      | "finalized"
      | "confirmed"
      | "processed"
      | "submitted"
      | "failed" = "submitted";
    let expiredOnChain = false;
    let confirmedSlot: number | null = data.simulation?.slot ?? null;

    for (let attempt = 0; attempt < LIVE_CONFIRM_MAX_ATTEMPTS; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, LIVE_CONFIRM_POLL_INTERVAL_MS));
      try {
        const confirmParams = new URLSearchParams({ signature });
        if (
          typeof data.lastValidBlockHeight === "number" &&
          Number.isFinite(data.lastValidBlockHeight) &&
          data.lastValidBlockHeight > 0
        ) {
          confirmParams.set(
            "lastValidBlockHeight",
            String(Math.floor(data.lastValidBlockHeight))
          );
        }
        const confRes = await fetch(
          `/api/solana-confirm?${confirmParams.toString()}`
        );
        if (!confRes.ok) continue;
        const confJson = (await confRes.json()) as {
          status?:
            | "finalized"
            | "confirmed"
            | "processed"
            | "failed"
            | "expired"
            | "pending";
          slot?: number | null;
        };
        if (typeof confJson.slot === "number") confirmedSlot = confJson.slot;
        if (confJson.status === "finalized" || confJson.status === "confirmed") {
          confirmationStatus = confJson.status;
          break;
        }
        if (confJson.status === "processed") confirmationStatus = "processed";
        if (confJson.status === "expired") {
          confirmationStatus = "failed";
          expiredOnChain = true;
          break;
        }
        if (confJson.status === "failed") {
          confirmationStatus = "failed";
          break;
        }
      } catch {
        // Continue polling
      }
    }

    const usdcOutUi = data.outAmount ? rawAmountToUi(data.outAmount, 6) : quoteOutUsdcUi;
    const tradeMeta = createLivePortfolioTradeMeta();
    recordLiveTrade({
      id: tradeMeta.id,
      walletAddress,
      side: "sell",
      mint: row.mint,
      symbol: row.symbol,
      inAmountUi: Number(safeAmountUi.toFixed(6)),
      inSymbol: row.symbol,
      outAmountUi: Number(usdcOutUi.toFixed(4)),
      outSymbol: "USDC",
      notionalUsd: Number((usdcOutUi || row.valueUsd).toFixed(2)),
      priceImpactPct: swapImpactPct,
      routeLabels:
        Array.isArray(data.routeLabels) && data.routeLabels.length > 0
          ? data.routeLabels
          : quoteRouteLabels.length > 0
            ? quoteRouteLabels
            : ["Jupiter v6"],
      signature,
      mainnetSlot: confirmedSlot,
      unitsConsumed: data.simulation?.unitsConsumed ?? null,
      confirmationStatus,
      timestamp: tradeMeta.timestamp,
    });
    requestWalletRefresh();

    if (confirmationStatus === "failed") {
      return {
        ok: false,
        confirmed: false,
        signature,
        error: expiredOnChain
          ? t(
              "Blockhash giao dịch đã hết hạn trước khi được xác nhận trên Solana Mainnet",
              "Transaction blockhash expired before confirmation on Solana Mainnet"
            )
          : t(
              "Giao dịch bị revert trên Solana Mainnet",
              "Transaction reverted on Solana Mainnet"
            ),
      };
    }

    if (confirmationStatus !== "confirmed" && confirmationStatus !== "finalized") {
      return {
        ok: false,
        confirmed: false,
        submitted: true,
        signature,
        usdcOutUi,
        error: t(
          "Đã gửi TX (chờ xác nhận Mainnet) — hãy kiểm tra trạng thái trên Solscan trước khi thao tác tiếp",
          "TX Submitted (awaiting finality) — verify status on Solscan before continuing"
        ),
      };
    }

    return { ok: true, confirmed: true, signature, usdcOutUi };
  };

  const handleQuickLiveSell = async (row: PortfolioPositionRow) => {
    if (!canSignLiveWallet || sellingMint) return;
    setSellingMint(row.mint);
    try {
      const result = await executeLiveJupiterSell(row, row.amount);
      if (result.submitted) {
        toast.warning(
          t(
            `Đã gửi TX bán ${row.symbol} (chờ xác nhận Mainnet)`,
            `${row.symbol} sell TX Submitted (awaiting finality)`
          ),
          {
            description: result.signature
              ? `TX: ${result.signature.slice(0, 8)}…${result.signature.slice(-6)} · ${t("Kiểm tra Solscan trước khi bán lại", "Check Solscan before retrying")}`
              : result.error,
          }
        );
        return;
      }
      if (result.cancelled) {
        toast.info(result.error || t("Đã hủy giao dịch", "Transaction cancelled"));
        return;
      }
      if (!result.ok || !result.confirmed) {
        throw new Error(result.error || "Live sell failed");
      }
      toast.success(
        t(
          `Đã xác nhận bán ${row.symbol} trên Mainnet (+${formatUsdExact(result.usdcOutUi ?? 0)} USDC)`,
          `Confirmed ${row.symbol} sell on Mainnet (+${formatUsdExact(result.usdcOutUi ?? 0)} USDC)`
        ),
        {
          description: result.signature
            ? `TX: ${result.signature.slice(0, 8)}…${result.signature.slice(-6)}`
            : undefined,
        }
      );
    } catch (err) {
      toast.error(
        t(`Bán ${row.symbol} trên ví thật thất bại`, `Mainnet ${row.symbol} sell failed`),
        { description: err instanceof Error ? err.message : undefined }
      );
    } finally {
      setSellingMint(null);
    }
  };

  const handleExecuteLiveRebalance = async () => {
    if (!canSignLiveWallet || rebalancingLive || liveRebalanceLegs.length === 0) return;
    setRebalancingLive(true);
    let succeeded = 0;
    let haltedOnPending = false;
    try {
      for (const leg of liveRebalanceLegs) {
        const res = await executeLiveJupiterSell(leg.row, leg.trimAmount);
        if (res.submitted) {
          haltedOnPending = true;
          toast.warning(
            t(
              `Đã gửi TX ${leg.row.symbol} (chờ xác nhận Mainnet) — dừng các lệnh tái cân bằng tiếp theo`,
              `${leg.row.symbol} TX Submitted (awaiting finality) — halted remaining rebalance legs`
            ),
            {
              description: res.signature
                ? `TX: ${res.signature.slice(0, 8)}…${res.signature.slice(-6)}`
                : res.error,
            }
          );
          break;
        }
        if (res.cancelled) {
          toast.info(
            res.error ||
              t(
                `Đã dừng tái cân bằng tại ${leg.row.symbol}`,
                `Rebalance stopped at ${leg.row.symbol}`
              )
          );
          break;
        }
        if (!res.ok || !res.confirmed) {
          toast.error(
            t(
              `Dừng tái cân bằng tại ${leg.row.symbol}`,
              `Rebalance halted on ${leg.row.symbol}`
            ),
            { description: res.error }
          );
          break;
        }
        succeeded += 1;
      }
      if (succeeded > 0 && !haltedOnPending) {
        toast.success(
          t(
            `Đã xác nhận tái cân bằng ${succeeded}/${liveRebalanceLegs.length} lệnh trên Solana Mainnet`,
            `Confirmed ${succeeded}/${liveRebalanceLegs.length} rebalance legs on Solana Mainnet`
          )
        );
        if (succeeded === liveRebalanceLegs.length) {
          setShowLiveRebalanceBar(false);
        }
      }
    } finally {
      setRebalancingLive(false);
    }
  };

  const handleRunAiSurgery = () => {
    if (sourceMode === "live" && isWatchOnlyWallet) {
      return;
    }
    if (sourceMode === "live" && walletAddress) {
      if (canSignLiveWallet && liveRebalanceLegs.length > 0 && !showLiveRebalanceBar) {
        setShowLiveRebalanceBar(true);
        return;
      }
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
    if (!row.canSellDemo || demoSellPending.current || sellingMint || !isCurrentDemoWallet(paperWallet, useWorkbenchStore.getState())) return;
    demoSellPending.current = true;
    setSellingMint(row.mint);
    try {
      const position = paperWallet.positions[row.mint];
      const decimals = KNOWN_MINT_DECIMALS[row.mint] ?? position?.decimals;
      if (!position || position.amount !== row.amount || !Number.isInteger(decimals) || decimals < 0 || decimals > 18) {
        throw new Error(t("Hãy tải lại vị thế", "Refresh this position"));
      }
      const amountRaw = uiAmountToRawString(row.amount, decimals);
      if (amountRaw === "0" || rawAmountToUi(amountRaw, decimals) !== row.amount) {
        throw new Error(t("Không xác minh được lượng bán", "Cannot verify the sell quantity"));
      }

      const intent = { inputMint: row.mint, outputMint: PORTFOLIO_USDC_MINT, amountRaw, slippageBps: 50 };
      const qs = new URLSearchParams({ ...intent, slippageBps: "50", inputDecimals: String(decimals), outputDecimals: "6" });
      const quoteRes = await fetch(`/api/jupiter-quote?${qs}`, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
      const { quote } = await quoteRes.json() as { quote?: JupiterLiveQuote };
      if (!quoteRes.ok || quote?.source !== "jupiter-live" || !quote.otherAmountThreshold ||
          quote.outputDecimals !== 6 || !matchesExactIn(quote, intent)) {
        throw new Error(t("Không xác minh được báo giá bán.", "Could not verify the sell quote."));
      }
      const res = await fetch("/api/jupiter-simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(intent),
        signal: AbortSignal.timeout(18_000),
      });
      const data = await res.json() as Partial<JupiterSimulateResponse> & { error?: string };
      const out = res.ok && verifiedSimulationOutput(data, amountRaw, quote.otherAmountThreshold);
      if (!out) {
        throw new Error(data.errSummary || data.error || t(
          "Không xác minh được kết quả bán. Hãy thử lại.", "Could not verify the sell result. Retry."));
      }
      if (!isCurrentDemoWallet(paperWallet, useWorkbenchStore.getState())) {
        throw new Error(t("Ví Demo đã thay đổi. Lệnh cũ đã hủy.", "Demo wallet changed. Previous order cancelled."));
      }
      const usdcReceived = exactAmountUi(out, 6);
      if (usdcReceived === null) {
        throw new Error(t("Số USDC nhận về vượt độ chính xác của Ví Demo.", "USDC proceeds exceed Demo wallet precision."));
      }
      const exec = executePaperSell(paperWallet, {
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
      if (exec.trade.inAmountUi !== row.amount || exec.trade.outAmountUi !== usdcReceived ||
          !await setPaperWallet(exec.state, paperWallet)) {
        throw new Error(t("Không thể lưu lệnh Demo. Số dư chưa đổi.", "Demo fill not saved. Balance unchanged."));
      }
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
      demoSellPending.current = false;
      setSellingMint(null);
    }
  };

  // The analytics sample may exclude unpriced, sub-cent and non-displayed
  // holdings. Never infer an empty wallet or low risk from that subtotal.
  const pricedSpotRows = snapshot.rows.filter(row => !row.isDefiPosition);
  const receipts = clmmReceiptMints(walletPortfolio?.defiPositions);
  const spotHoldings = (walletPortfolio?.holdings ?? []).filter(h => !receipts.has(h.mint));
  const truncated = Math.max(0, (walletPortfolio?.tokenCount ?? 0) - (walletPortfolio?.holdings.length ?? 0));
  const spotCount = spotHoldings.length + truncated;
  const omittedHoldings = sourceMode === "live" ? Math.max(0, spotCount - pricedSpotRows.length) : 0;
  const incomplete = snapshot.partial || omittedHoldings > 0;
  const unvaluedRows = omittedHoldings ? spotHoldings.filter(h =>
    !pricedSpotRows.some(row => row.mint === h.mint && row.tokenProgram === h.tokenProgram)) : [];
  const noValuation = incomplete && snapshot.rows.length === 0 && !snapshot.defiDebtUsd;
  const emptyHoldingsLabel = noValuation
    ? t("Chưa tính được tỷ trọng theo USD.", "USD allocation unavailable.")
    : t("Chưa có tài sản nào.", "No holdings to display.");
  const riskBadgeMeta = incomplete
    ? {
        label: t("Thiếu dữ liệu", "Partial"),
        tone: "text-amber-300",
        pill: "border-amber-400/35 bg-amber-400/10 text-amber-300",
      }
    : snapshot.riskLevel === "high"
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

  // Build live token logo URL map from connected wallet holdings & loaded Solana pools
  const imageUrlByMint = useMemo(() => {
    const map: Record<string, string> = {};
    for (const p of pools) {
      if (p.baseMint && p.baseImageUrl && !map[p.baseMint]) {
        map[p.baseMint] = p.baseImageUrl;
      }
    }
    for (const h of walletPortfolio?.holdings ?? []) {
      const url = h.logoUrl;
      if (h.mint && url) {
        map[h.mint] = url;
      }
    }
    return map;
  }, [pools, walletPortfolio?.holdings]);

  const getMintImageUrl = (mint?: string | null): string | null => {
    if (!mint) return null;
    if (imageUrlByMint[mint]) return imageUrlByMint[mint];
    const unwrapped = unwrapCanonicalMint(mint);
    if (unwrapped && imageUrlByMint[unwrapped]) {
      return imageUrlByMint[unwrapped];
    }
    return null;
  };

  // Precompute SVG donut chart segments with subtle inter-slice spacing
  const donutSegments = useMemo(() => {
    const positiveRows = donutRows.filter((r) => r.weightPct > 0);
    const totalWeight = positiveRows.reduce((acc, r) => acc + r.weightPct, 0);
    if (totalWeight <= 0) return [];
    let cumLen = 0;
    return positiveRows.map((row) => {
      const key =
        "positionId" in row && row.positionId ? row.positionId : "tokenProgram" in row && row.tokenProgram
          ? `${row.mint}:${row.tokenProgram}`
          : row.mint;
      const rawLen = (row.weightPct / totalWeight) * DONUT_CIRCUMFERENCE;
      const gapPx = positiveRows.length >= 2 ? Math.min(2.5, rawLen * 0.35) : 0;
      const dashLen = Math.max(1.5, rawLen - gapPx);
      const dashOffset = -(cumLen + gapPx / 2);
      cumLen += rawLen;
      return { key, row, dashLen, dashOffset };
    });
  }, [donutRows]);

  const activeDonutSegment = useMemo(
    () =>
      hoveredDonutKey
        ? donutSegments.find((seg) => seg.key === hoveredDonutKey) ?? null
        : null,
    [donutSegments, hoveredDonutKey]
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

  const visibleLiveTrades = filteredLiveTrades.slice(
    0,
    showAllHistory ? HISTORY_MAX_VISIBLE : HISTORY_INITIAL_VISIBLE
  );
  const visibleDemoTrades = paperWallet.trades.slice(
    0,
    showAllHistory ? HISTORY_MAX_VISIBLE : HISTORY_INITIAL_VISIBLE
  );
  const activeHistoryTotal = Math.min(
    sourceMode === "live" ? filteredLiveTrades.length : paperWallet.trades.length,
    HISTORY_MAX_VISIBLE
  );

  return (
    <div
      data-testid="portfolio-panel"
      className="@container flex h-full min-h-0 w-full flex-col overflow-hidden bg-surface-0 text-zinc-100"
    >
      {/* Top Header Bar */}
      <div className="flex min-h-9 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-1 px-3 py-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h2 className="truncate text-sm font-semibold tracking-tight text-zinc-100">
            {t("Danh mục", "Portfolio")}
          </h2>

          {sourceMode === "live" && walletAddress && (
            <span
              title={walletAddress}
              className="font-mono text-[11px] tabular-nums text-zinc-400"
            >
              {shortenSolanaAddress(walletAddress)}
            </span>
          )}
          {incomplete && omittedHoldings === 0 && (
            <span className="text-[11px] text-amber-300">
              {isDemo && paperWallet.readOnly ? t("Bản lưu Demo không đầy đủ · Chỉ đọc", "Incomplete Demo snapshot · Read only")
                : isDemo ? t("Có giá ghi nhận lần cuối", "Includes last known prices")
                : t("Thiếu dữ liệu ví hoặc DeFi", "Incomplete wallet or DeFi data")}
            </span>
          )}
          {omittedHoldings > 0 && (
            <span className="text-[11px] text-amber-300">
              {t(`Chưa tính ${omittedHoldings} tài sản`, `${omittedHoldings} ${omittedHoldings === 1 ? "holding" : "holdings"} excluded`)}
            </span>
          )}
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

      {/* Inline Live Mainnet Rebalance Confirmation Strip (only for connected real wallet) */}
      {showLiveRebalanceBar && canSignLiveWallet && liveRebalanceLegs.length > 0 && (
        <div
          data-testid="portfolio-live-rebalance-bar"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-emerald-500/25 bg-emerald-950/20 px-3 py-2 text-[11px]"
        >
          <div className="min-w-0 flex-1 text-zinc-200">
            <span className="font-semibold text-emerald-300">
              {t("Tái cân bằng Mainnet (25% → USDC):", "Mainnet Rebalance (25% → USDC):")}
            </span>{" "}
            {liveRebalanceLegs
              .map(
                (l) =>
                  `${formatQtyAdaptive(l.trimAmount)} ${l.row.symbol} (~${formatUsdCompact(l.trimUsd)})`
              )
              .join(" · ")}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              disabled={rebalancingLive}
              onClick={() => void handleExecuteLiveRebalance()}
              className="inline-flex h-6 items-center gap-1 rounded-[var(--radius-control)] bg-btn-primary px-2 text-[11px] font-semibold text-btn-primary-fg transition-colors hover:bg-btn-primary-hover disabled:opacity-50"
            >
              {rebalancingLive && <Loader2 className="h-3 w-3 animate-spin" />}
              <span>{t("Ký trên ví thật", "Sign on Wallet")}</span>
            </button>
            <button
              type="button"
              disabled={rebalancingLive}
              onClick={() => {
                setShowLiveRebalanceBar(false);
                if (walletAddress) {
                  onRunAiPrompt(
                    buildWalletSurgeryPrompt(
                      walletAddress,
                      walletName || shortenSolanaAddress(walletAddress),
                      locale
                    )
                  );
                }
              }}
              className="inline-flex h-6 items-center rounded-[var(--radius-control)] border border-border bg-surface-2 px-2 text-[11px] text-zinc-200 hover:bg-surface-3"
            >
              {t("Mở kế hoạch AI", "AI Plan")}
            </button>
            <button
              type="button"
              aria-label={t("Đóng", "Close")}
              onClick={() => setShowLiveRebalanceBar(false)}
              className="inline-flex h-6 w-6 items-center justify-center rounded text-zinc-400 hover:text-zinc-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Main Scrollable Body */}
      <div className="daneon-scroll min-h-0 flex-1 overflow-y-auto px-3 pt-2.5 pb-8">
        {showLiveEmptyState ? (
          <div className="flex h-full min-h-[280px] flex-col items-center justify-center gap-3 rounded-[var(--radius-panel)] border border-border bg-surface-1 p-6 text-center">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-border bg-surface-2 text-zinc-300">
              <Wallet className="h-4.5 w-4.5" aria-hidden="true" />
            </div>
            <div className="max-w-sm space-y-1">
              <h3 className="text-sm font-semibold text-zinc-100">
                {t("Chưa kết nối ví Solana", "No Solana wallet connected")}
              </h3>
              <p className="text-xs leading-relaxed text-zinc-400">
                {locale === "vi" ? (
                  <>
                    Kết nối Phantom / Solflare hoặc nhập địa chỉ theo dõi để xem
                    tài sản{" "}
                    <span className="whitespace-nowrap">on-chain</span>.
                  </>
                ) : (
                  <>
                    Connect Phantom / Solflare or watch a Solana address to view{" "}
                    <span className="whitespace-nowrap">on-chain</span>{" "}
                    balances.
                  </>
                )}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <button
                type="button"
                onClick={onOpenWalletConnect}
                className="inline-flex h-8 items-center gap-1.5 rounded-[var(--radius-control)] bg-btn-primary px-3.5 text-xs font-semibold text-btn-primary-fg transition hover:bg-btn-primary-hover"
              >
                <Wallet className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t("Kết nối ví", "Connect Wallet")}</span>
              </button>
              <button
                type="button"
                onClick={() => useWorkbenchStore.getState().setTradingMode("demo")}
                className="inline-flex h-8 items-center gap-1.5 rounded-[var(--radius-control)] border border-border bg-surface-2 px-3 text-xs font-medium text-zinc-200 transition hover:border-zinc-500 hover:bg-surface-3"
              >
                <span>{t("Quay lại Demo", "Back to Demo")}</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="mx-auto flex w-full max-w-[920px] flex-col gap-2.5 pb-8">
            {/* Row 1: 4 Overview KPI Cards */}
            <div
              data-testid="portfolio-kpi-grid"
              className="grid shrink-0 grid-cols-2 gap-2 @xl:grid-cols-4"
            >
              {/* KPI 1: Total Equity */}
              <div className="flex min-w-0 flex-col justify-between rounded-[var(--radius-panel)] border border-border bg-surface-1 px-3 py-2.5">
                <div className="whitespace-nowrap text-[11px] font-medium text-zinc-400">
                  {incomplete ? isDemo ? t("Ước tính từ giá cũ", "Last-mark estimate") : t("Giá trị đã tính", "Priced subtotal")
                    : t("Giá trị ròng", "Net equity")}
                </div>
                <div
                  data-testid="portfolio-kpi-equity"
                  className="mt-1 font-mono text-[15px] leading-tight font-semibold tabular-nums text-zinc-50"
                >
                  {noValuation ? "—" : formatUsdExact(snapshot.totalEquityUsd)}
                </div>
                <div
                  title={
                    isDemo
                      ? (snapshot.defiDebtUsd ?? 0) > 0
                        ? `${snapshot.rows.length} ${t("tài sản", "assets")} · ${t("Nợ Kamino", "Kamino Debt")}: -${formatUsdExact(snapshot.defiDebtUsd ?? 0)}`
                        : undefined
                      : undefined
                  }
                  className="mt-1 truncate text-[11px] text-zinc-400"
                >
                  {isDemo
                    ? (snapshot.defiDebtUsd ?? 0) > 0
                      ? t(
                          `${snapshot.rows.length} tài sản · Nợ -${formatUsdExact(snapshot.defiDebtUsd ?? 0)}`,
                          `${snapshot.rows.length} assets · Debt -${formatUsdExact(snapshot.defiDebtUsd ?? 0)}`
                        )
                      : t(
                          `${snapshot.rows.length} tài sản`,
                          `${snapshot.rows.length} ${snapshot.rows.length === 1 ? "asset" : "assets"}`
                        )
                    : snapshot.defiDebtUsd
                      ? t(`Nợ đã ghi nhận −${formatUsdExact(snapshot.defiDebtUsd)}`, `Recorded debt −${formatUsdExact(snapshot.defiDebtUsd)}`)
                    : omittedHoldings > 0
                      ? t(`Đã tính ${pricedSpotRows.length}/${spotCount} tài sản`,
                          `${pricedSpotRows.length} of ${spotCount} valued`)
                    : (walletPortfolio?.defiPositions?.length ?? 0) > 0
                      ? t(
                          `${snapshot.rows.length} tài sản · ${walletPortfolio!.defiPositions!.length} DeFi`,
                          `${snapshot.rows.length} ${snapshot.rows.length === 1 ? "asset" : "assets"} · ${walletPortfolio!.defiPositions!.length} DeFi`
                        )
                      : t(
                          `${snapshot.rows.length} tài sản`,
                          `${snapshot.rows.length} ${snapshot.rows.length === 1 ? "asset" : "assets"}`
                        )}
                </div>
              </div>

              {/* KPI 2: Net PnL (Simulated) or Volatile Exposure (Live) */}
              <div className="flex min-w-0 flex-col justify-between rounded-[var(--radius-panel)] border border-border bg-surface-1 px-3 py-2.5">
                <div className="whitespace-nowrap text-[11px] font-medium text-zinc-400">
                  {isDemo
                    ? t("Lãi/Lỗ ròng", "Net PnL")
                    : t("Biến động", "Volatile")}
                </div>
                {isDemo ? (
                  <>
                    <div
                      data-testid="portfolio-kpi-pnl"
                      className={`mt-1 flex flex-wrap items-baseline gap-1 font-mono text-[15px] leading-tight font-semibold tabular-nums ${netPnlDisplay.toneClass}`}
                    >
                      <span>{netPnlDisplay.usdText}</span>
                      <span className="text-[11.5px] font-medium">
                        ({netPnlDisplay.pctText ?? "0.0%"})
                      </span>
                    </div>
                    <div
                      title={`${t("Vốn gốc:", "Baseline:")} ${formatUsdExact(snapshot.baselineUsdc ?? INITIAL_PAPER_USDC)} · ${t("Đã chốt:", "Realized:")} ${realizedPnlDisplay.usdText}`}
                      className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 font-mono text-[10.5px] leading-snug tabular-nums text-zinc-400"
                    >
                      <span className="whitespace-nowrap">
                        {t("Vốn", "Base")}{" "}
                        {formatUsdCompact(snapshot.baselineUsdc ?? INITIAL_PAPER_USDC)}
                      </span>
                      <span aria-hidden="true" className="text-zinc-600">
                        ·
                      </span>
                      <span className="whitespace-nowrap">
                        {t("Chốt:", "Realized:")} {realizedPnlDisplay.usdText}
                      </span>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="mt-1 font-mono text-[15px] leading-tight font-semibold tabular-nums text-zinc-100">
                      {noValuation ? "—" : formatUsdCompact(snapshot.positionsValueUsd)}
                    </div>
                    <div
                      title={
                        snapshot.riskySharePct == null ? undefined : liveToken2022Count > 0
                          ? `${snapshot.riskySharePct.toFixed(1)}% ${t("biến động", "volatile")} · ${liveToken2022Count.toLocaleString("en-US")} Token-2022`
                          : `${snapshot.riskySharePct.toFixed(1)}% ${t("biến động", "volatile")}`
                      }
                      className="mt-1 truncate text-[11px] text-zinc-400"
                    >
                      {snapshot.riskySharePct == null ? "—" : liveToken2022Count > 0
                        ? `${snapshot.riskySharePct.toFixed(1)}% ${t("biến động", "volatile")} · ${liveToken2022Count.toLocaleString("en-US")} T22`
                        : `${snapshot.riskySharePct.toFixed(1)}% ${t("tổng tài sản", "of portfolio")}`}
                    </div>
                  </>
                )}
              </div>

              {/* KPI 3: Available USDC (Simulated) or Total Stablecoins (Live) */}
              <div className="flex min-w-0 flex-col justify-between rounded-[var(--radius-panel)] border border-border bg-surface-1 px-3 py-2.5">
                <div className="whitespace-nowrap text-[11px] font-medium text-zinc-400">
                  {isDemo
                    ? t("USDC khả dụng", "Available USDC")
                    : t("Stablecoins", "Stablecoins")}
                </div>
                <div
                  data-testid="portfolio-kpi-usdc"
                  className="mt-1 flex flex-wrap items-baseline gap-1 font-mono text-[15px] leading-tight font-semibold tabular-nums text-zinc-50"
                >
                  <span>
                    {noValuation ? "—" : formatUsdExact(
                      isDemo ? snapshot.availableUsdcUsd : snapshot.stableUsd
                    )}
                  </span>
                  {!incomplete && <span className="text-[11.5px] font-medium text-zinc-400">
                    (
                    {(isDemo && snapshot.grossAssetsUsd > 0
                      ? (snapshot.availableUsdcUsd / snapshot.grossAssetsUsd) * 100
                      : snapshot.stablePct
                    ).toFixed(1)}
                    %)
                  </span>}
                </div>
                <div className="mt-1 truncate text-[11px] text-zinc-400">
                  {incomplete ? "—" : isDemo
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
              <div className="flex min-w-0 flex-col justify-between rounded-[var(--radius-panel)] border border-border bg-surface-1 px-3 py-2.5">
                <div className="flex items-center justify-between gap-1.5 text-[11px] font-medium text-zinc-400">
                  <span className="whitespace-nowrap">
                    {t("Mức rủi ro", "Risk Level")}
                  </span>
                  <span
                    className={`shrink-0 rounded border px-1.5 py-0.2 text-[10px] font-semibold ${riskBadgeMeta.pill}`}
                  >
                    {!incomplete && snapshot.rows.length === 0 ? t("Trống", "Empty") : riskBadgeMeta.label}
                  </span>
                </div>
                <div
                  data-testid="portfolio-kpi-risk"
                  className={`mt-1 truncate font-mono text-[15px] leading-tight font-semibold tabular-nums ${riskBadgeMeta.tone}`}
                >
                  {incomplete ? t("Chưa đủ dữ liệu", "Incomplete") : snapshot.rows.length === 0
                    ? t("Ví trống ($0)", "Empty Wallet ($0)")
                    : snapshot.topVolatileSymbol
                      ? `${snapshot.topVolatileSymbol.replace(/\s*\([^)]*\)\s*/g, "").trim() || snapshot.topVolatileSymbol} ${snapshot.topVolatileSharePct.toFixed(1)}%`
                      : t("100% Tiền mặt", "100% Cash")}
                </div>
                <div className="mt-1 truncate text-[11px] text-zinc-400">
                  {incomplete ? "—" : snapshot.rwaSharePct > 0
                    ? `Crypto ${pureCryptoSharePct.toFixed(1)}% · RWA ${snapshot.rwaSharePct.toFixed(1)}%`
                    : `Crypto ${pureCryptoSharePct.toFixed(1)}% · Stable ${snapshot.stablePct.toFixed(1)}%`}
                </div>
              </div>
            </div>

            {/* Row 2: Minimalist 3-Column Progressive-Disclosure Assets Table */}
            <div
              data-testid="portfolio-positions-table"
              className="shrink-0 overflow-hidden rounded-[var(--radius-panel)] border border-border bg-surface-1"
            >
              <div className="flex items-center justify-between gap-2 border-b border-border bg-surface-2 px-3 py-1.5">
                <span className="text-xs font-semibold text-zinc-100">
                  {t("Tài sản", "Assets")} ({snapshot.rows.length + unvaluedRows.length})
                </span>
              </div>
              <div
                tabIndex={0}
                role="region"
                aria-label={t("Bảng tài sản", "Assets table")}
                className="w-full"
              >
                <table className="w-full table-fixed border-collapse text-left font-mono text-[11.5px] tabular-nums">
                  <thead className="bg-surface-1 font-sans text-[10.5px] uppercase text-zinc-400">
                    <tr className="border-b border-border">
                      <th scope="col" className="w-[46%] px-3 py-1.5 font-medium">
                        {t("Tài sản", "Asset")}
                      </th>
                      <th scope="col" className="w-[27%] whitespace-nowrap px-3 py-1.5 text-left font-medium">
                        {t("Số lượng", "Balance")}
                      </th>
                      <th scope="col" className="w-[27%] whitespace-nowrap px-3 py-1.5 text-right font-medium">
                        {t("Giá trị", "Value")}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {snapshot.rows.length === 0 && !unvaluedRows.length ? (
                      <tr>
                        <td
                          colSpan={3}
                          className="px-3 py-5 text-center font-sans text-xs text-zinc-400"
                        >
                          {emptyHoldingsLabel}
                        </td>
                      </tr>
                    ) : (
                      snapshot.rows.map((row, idx) => {
                        const rowKey = row.positionId ?? (row.tokenProgram
                          ? `${row.mint}:${row.tokenProgram}`
                          : row.mint);
                        const isExpanded = expandedAssetKey === rowKey;
                        const isLast = idx === snapshot.rows.length - 1;
                        const drawerId = `portfolio-asset-detail-${idx}`;
                        const isSelling = sellingMint === row.mint;
                        const isStable =
                          row.group === "stable" || row.mint === PORTFOLIO_USDC_MINT;
                        const pnlVal = row.unrealizedPnlUsd;
                        const pnlPct = row.unrealizedPnlPct;
                        const rowPnl =
                          pnlVal !== null && !isStable
                            ? formatPnlDisplay(pnlVal, pnlPct ?? 0)
                            : null;
                        const canOpenChart =
                          row.mint !== PORTFOLIO_USDC_MINT &&
                          (!row.isDefiPosition || Boolean(row.poolAddress));
                        const canSell =
                          (row.canSellDemo && !paperWallet.readOnly) ||
                          (canSignLiveWallet && !row.isDefiPosition &&
                            row.mint !== PORTFOLIO_USDC_MINT &&
                            row.amount > 0);

                        const toggleRow = () =>
                          setExpandedAssetKey((cur) => (cur === rowKey ? null : rowKey));

                        return (
                          <Fragment key={rowKey}>
                            <tr
                              data-testid={`portfolio-pos-row-${row.symbol}`}
                              tabIndex={0}
                              aria-expanded={isExpanded}
                              aria-controls={drawerId}
                              onClick={toggleRow}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" || e.key === " ") {
                                  e.preventDefault();
                                  toggleRow();
                                }
                              }}
                              className={`group cursor-pointer transition-colors ${
                                isExpanded
                                  ? "bg-surface-2/45"
                                  : `hover:bg-surface-2/50 ${isLast ? "" : "border-b border-border"}`
                              }`}
                            >
                              <td className="px-3 py-2">
                                <div className="flex min-w-0 items-center gap-2">
                                  <CoinIcon
                                    symbol={row.symbol}
                                    mint={row.mint}
                                    imageUrl={getMintImageUrl(row.mint)}
                                    fallbackColor={row.color}
                                    size={20}
                                  />
                                  <span
                                    title={row.symbol}
                                    className="truncate font-sans text-xs font-semibold text-zinc-100"
                                  >
                                    {row.symbol}
                                  </span>
                                  {row.isDefiPosition && (
                                    <span className="shrink-0 rounded border border-sky-400/35 bg-sky-400/10 px-1 py-0.2 font-sans text-[9.5px] font-semibold text-sky-300">
                                      {row.defiKind === "clmm-lp"
                                        ? "LP"
                                        : row.defiKind === "kamino-collateral"
                                          ? t("Thế chấp", "Collat")
                                          : "DeFi"}
                                    </span>
                                  )}
                                  {row.tokenProgram === "token-2022" && (
                                    <span
                                      title="Token-2022"
                                      className="shrink-0 rounded border border-amber-400/35 bg-amber-400/10 px-1 py-0.2 font-sans text-[9.5px] font-semibold text-amber-300"
                                    >
                                      T22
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
                                className="whitespace-nowrap px-3 py-2 text-left text-zinc-200"
                              >
                                {formatQtyAdaptive(row.amount)}
                              </td>
                              <td className="whitespace-nowrap px-3 py-2 text-right font-semibold text-zinc-100">
                                <span className="inline-flex items-center justify-end gap-1.5">
                                  <span>{row.valueUsd > 0 ? formatUsdExact(row.valueUsd) : "—"}</span>
                                  {isExpanded ? (
                                    <ChevronDown
                                      className="h-3.5 w-3.5 shrink-0 text-zinc-400"
                                      aria-hidden="true"
                                    />
                                  ) : (
                                    <ChevronRight
                                      className="h-3.5 w-3.5 shrink-0 text-zinc-500 transition-colors group-hover:text-zinc-300"
                                      aria-hidden="true"
                                    />
                                  )}
                                </span>
                              </td>
                            </tr>

                            {isExpanded && (
                              <tr
                                id={drawerId}
                                data-testid={`portfolio-pos-detail-${row.symbol}`}
                                className={`bg-surface-2/40 ${isLast ? "" : "border-b border-border"}`}
                              >
                                <td colSpan={3} className="px-3 pt-1 pb-2.5">
                                  <div className="flex flex-col gap-2.5 rounded-[var(--radius-control)] border border-border/70 bg-surface-0/75 px-3 py-2">
                                    <div className="grid grid-cols-2 gap-x-4 gap-y-2 @[440px]:flex @[440px]:flex-wrap @[440px]:items-center @[440px]:gap-x-5">
                                      <div className="flex flex-col">
                                        <span className="font-sans text-[10px] text-zinc-500">
                                          {t("Tỷ trọng", "Weight")}
                                        </span>
                                        <span className="text-[11.5px] font-medium text-zinc-200">
                                          {row.weightPct.toFixed(1)}%
                                        </span>
                                      </div>

                                      {!isStable && row.livePriceUsd > 0 && (
                                        <div className="flex flex-col">
                                          <span className="font-sans text-[10px] text-zinc-500">
                                            {t("Giá hiện tại", "Price")}
                                          </span>
                                          <span className="text-[11.5px] font-medium text-zinc-200">
                                            {formatPositionPrice(row.livePriceUsd)}
                                          </span>
                                        </div>
                                      )}

                                      {isDemo && !isStable && row.avgEntryPriceUsd !== null && (
                                        <div className="flex flex-col">
                                          <span className="font-sans text-[10px] text-zinc-500">
                                            {t("Giá vốn", "Avg Entry")}
                                          </span>
                                          <span className="text-[11.5px] font-medium text-zinc-300">
                                            {formatPositionPrice(row.avgEntryPriceUsd)}
                                          </span>
                                        </div>
                                      )}

                                      {isDemo && !isStable && rowPnl && (
                                        <div className="flex flex-col">
                                          <span className="font-sans text-[10px] text-zinc-500">
                                            {t("Lãi/Lỗ", "PnL")}
                                          </span>
                                          <span className={`text-[11.5px] font-semibold ${rowPnl.toneClass}`}>
                                            {rowPnl.usdText} ({rowPnl.pctText ?? "0.0%"})
                                          </span>
                                        </div>
                                      )}
                                    </div>

                                    {(canOpenChart || canSell) && (
                                      <div className="flex flex-wrap items-center justify-end gap-1.5 border-t border-border/60 pt-2 font-sans">
                                        {canOpenChart && (
                                          <button
                                            type="button"
                                            data-testid={`portfolio-open-chart-${row.symbol}`}
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              onOpenPoolChart(
                                                row.poolAddress || poolAddressByMint[row.mint] || "",
                                                row.symbol
                                              );
                                            }}
                                            className="inline-flex h-6 items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-2 px-2 text-[11px] font-medium text-zinc-200 transition-colors hover:border-zinc-500 hover:bg-surface-3 hover:text-white"
                                          >
                                            <BarChart2 className="h-3 w-3 shrink-0" aria-hidden="true" />
                                            <span>{t("Biểu đồ", "Chart")}</span>
                                          </button>
                                        )}
                                        {canSell && (
                                          <button
                                            type="button"
                                            data-testid={`portfolio-sell-${row.symbol}`}
                                            disabled={Boolean(sellingMint) || rebalancingLive}
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              void (row.canSellDemo
                                                ? handleQuickDemoSell(row)
                                                : handleQuickLiveSell(row));
                                            }}
                                            className="inline-flex h-6 items-center gap-1 rounded-[var(--radius-control)] border border-down/40 bg-down/10 px-2 text-[11px] font-semibold text-down transition-colors hover:bg-down/20 disabled:opacity-50"
                                          >
                                            {isSelling && (
                                              <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                                            )}
                                            <span>{t("Bán", "Sell")}</span>
                                          </button>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            )}
                          </Fragment>
                        );
                      })
                    )}
                    {unvaluedRows.map(h => (
                      <tr key={h.tokenProgram + h.mint} className="border-t border-border text-zinc-300">
                        <td className="px-3 py-2" title={h.mint}>
                          <div className="flex items-center gap-2">
                            <CoinIcon symbol={h.symbol} mint={h.mint} imageUrl={h.logoUrl} size={16} />
                            <span className="truncate">{h.symbol}</span>
                          </div>
                        </td>
                        <td className="px-3 py-2">{formatQtyAdaptive(h.amount)}</td>
                        <td className="px-3 py-2 text-right text-zinc-400">
                          {h.priceUsd > 0 ? "<$0.01" : t("Thiếu giá", "Unpriced")}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Row 3: DeFi Positions (Demo) */}
            {sourceMode === "demo" &&
              snapshot.demoDefiPositions &&
              snapshot.demoDefiPositions.length > 0 && (
                <div
                  data-testid="portfolio-demo-defi-positions"
                  className="shrink-0 overflow-hidden rounded-[var(--radius-panel)] border border-border bg-surface-1"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-2 px-3 py-1.5">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-100">
                      <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-sky-400" aria-hidden="true" />
                      <span>
                        {t("Vị thế DeFi", "DeFi Positions")} (
                        {snapshot.demoDefiPositions.length})
                      </span>
                    </div>
                    {(snapshot.defiDebtUsd ?? 0) > 0 && (
                      <span className="shrink-0 font-mono text-[10.5px] font-medium tabular-nums text-down">
                        {t("Nợ vay", "Debt")}: -{formatUsdExact(snapshot.defiDebtUsd ?? 0)}
                      </span>
                    )}
                  </div>
                  <div className="divide-y divide-border">
                    {snapshot.demoDefiPositions.map((pos) => (
                      <div
                        key={pos.mint}
                        className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 px-3 py-2 text-xs"
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          <CoinIcon
                            symbol={pos.symbol}
                            mint={pos.mint}
                            imageUrl={getMintImageUrl(pos.mint)}
                            fallbackColor={pos.color}
                            size={20}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate font-medium text-zinc-100">
                                {pos.symbol}
                              </span>
                              <span
                                className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[10px] ${
                                  pos.defiKind === "kamino-debt"
                                    ? "border-down/35 bg-down/10 text-down"
                                    : "border-border bg-surface-2 text-zinc-300"
                                }`}
                              >
                                {pos.defiKind === "kamino-debt"
                                  ? t("Khoản vay", "Borrow Debt")
                                  : pos.defiKind === "kamino-collateral"
                                    ? t("Tài sản thế chấp", "Collateral")
                                    : pos.defiKind === "kamino-supply"
                                      ? t("Gửi sinh lời", "Lend Supply")
                                      : "CLMM LP"}
                              </span>
                            </div>
                            {(pos.defiKind !== "clmm-lp" || pos.mint.includes(":inventory:")) && pos.amount > 0 && (
                              <div className="mt-0.5 font-mono text-[11px] tabular-nums text-zinc-400">
                                {formatQtyAdaptive(pos.amount)}{" "}
                                {pos.defiKind === "kamino-debt" ? "USDC" : ""}
                              </div>
                            )}
                          </div>
                        </div>
                        <span
                          className={`shrink-0 font-mono text-xs font-semibold tabular-nums ${
                            pos.valueUsd < 0 ? "text-down" : "text-zinc-100"
                          }`}
                        >
                          {pos.valueUsd < 0
                            ? `-${formatUsdExact(Math.abs(pos.valueUsd))}`
                            : formatUsdExact(pos.valueUsd)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

            {/* Row 3: DeFi Positions (On-Chain) */}
            {sourceMode === "live" &&
              walletPortfolio?.defiPositions &&
              walletPortfolio.defiPositions.length > 0 && (
                <div
                  data-testid="portfolio-onchain-defi-positions"
                  className="shrink-0 overflow-hidden rounded-[var(--radius-panel)] border border-border bg-surface-1"
                >
                  <div className="flex items-center justify-between gap-2 border-b border-border bg-surface-2 px-3 py-1.5">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-100">
                      <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
                      <span>
                        {t("Vị thế DeFi", "DeFi Positions")} (
                        {walletPortfolio.defiPositions.length})
                      </span>
                    </div>
                  </div>
                  <div className="divide-y divide-border">
                    {walletPortfolio.defiPositions.map((pos) => {
                      const iconSymbol =
                        pos.symbol?.includes("/")
                          ? pos.symbol
                          : pos.label?.includes("/")
                            ? pos.label
                            : pos.symbol || pos.label;
                      return (
                        <div
                          key={pos.id}
                          className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 px-3 py-2 text-xs"
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-2">
                            <CoinIcon
                              symbol={iconSymbol}
                              mint={pos.mint}
                              imageUrl={getMintImageUrl(pos.mint)}
                              size={20}
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="truncate font-medium text-zinc-100">
                                  {pos.label}
                                </span>
                                {pos.metaText && (
                                  <span className="shrink-0 rounded border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">
                                    {pos.metaText}
                                  </span>
                                )}
                              </div>
                              {typeof pos.amountUi === "number" && pos.amountUi > 0 && (
                                <div className="mt-0.5 font-mono text-[11px] tabular-nums text-zinc-400">
                                  {formatQtyAdaptive(pos.amountUi)} {pos.symbol}
                                </div>
                              )}
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            {pos.valueUsd === 0 && <span>{t("Chưa định giá", "Unpriced")}</span>}
                            {pos.valueUsd !== 0 && (
                              <span
                                className={`font-mono text-xs font-semibold tabular-nums ${
                                  pos.valueUsd < 0 ? "text-down" : "text-zinc-100"
                                }`}
                              >
                                {pos.valueUsd < 0
                                  ? `-${formatUsdExact(Math.abs(pos.valueUsd))}`
                                  : formatUsdExact(pos.valueUsd)}
                              </span>
                            )}
                            <a
                              href={pos.solscanUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex h-6 items-center gap-1 rounded border border-border bg-surface-2 px-1.5 text-[10.5px] text-zinc-300 hover:border-zinc-500 hover:text-white"
                            >
                              <span>Solscan</span>
                              <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
                            </a>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

            {/* Row 4: Tracked Strategies */}
            {filteredStrategyRuns.length > 0 && (
              <div
                data-testid="portfolio-strategy-workflows"
                className="shrink-0 overflow-hidden rounded-[var(--radius-panel)] border border-border bg-surface-1"
              >
                <div className="flex items-center justify-between gap-2 border-b border-border bg-surface-2 px-3 py-1.5">
                  <span className="text-xs font-semibold text-zinc-100">
                    {t("Chiến lược", "Strategies")} ({filteredStrategyRuns.length})
                  </span>
                </div>

                <div className="divide-y divide-border">
                  {filteredStrategyRuns.map((run) => {
                    const ref = run.poolAddress ? poolsByAddress.get(run.poolAddress) : undefined;
                    const mismatched = ref && (ref.baseMint !== run.baseMint || !!ref.suspiciousFlags?.length);
                    const liveStatus = computeStrategyRunLiveStatus(run, mismatched ? null : livePricesByMint[run.baseMint]);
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
                    const isExpanded = expandedStrategyId === run.id;
                    const strategyDrawerId = `portfolio-strategy-detail-${run.id.replace(/[^a-zA-Z0-9_-]/g, "")}`;
                    const priceDeltaPct = liveStatus.priceChangePct;
                    const priceDeltaTone =
                      priceDeltaPct === null || Math.abs(priceDeltaPct) < 0.05
                        ? "text-zinc-400"
                        : priceDeltaPct > 0
                          ? "text-up"
                          : "text-down";
                    const chartPoolAddr =
                      run.poolAddress || poolAddressByMint[run.baseMint] || "";

                    return (
                      <div
                        key={run.id}
                        data-testid={`portfolio-workflow-run-${run.id}`}
                        className="text-[11.5px]"
                      >
                        <button
                          type="button"
                          aria-expanded={isExpanded}
                          aria-controls={strategyDrawerId}
                          onClick={() =>
                            setExpandedStrategyId((cur) =>
                              cur === run.id ? null : run.id
                            )
                          }
                          className={`group flex w-full cursor-pointer flex-wrap items-center justify-between gap-2 px-3 py-2 text-left transition-colors ${
                            isExpanded
                              ? "bg-surface-2/50"
                              : "hover:bg-surface-2/50"
                          }`}
                        >
                          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                            {run.baseSymbol && (
                              <CoinIcon
                                symbol={run.baseSymbol}
                                mint={run.baseMint}
                                imageUrl={getMintImageUrl(run.baseMint)}
                                size={18}
                              />
                            )}
                            <span className="min-w-0 truncate font-medium text-zinc-100 group-hover:text-white">
                              {localizedRunTitle}
                            </span>
                            {runTimeLabel && (
                              <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-zinc-500">
                                {runTimeLabel}
                              </span>
                            )}
                            <span
                              className={`shrink-0 font-mono text-[11px] font-medium tabular-nums ${statusTone}`}
                            >
                              {statusText}
                            </span>
                            {liveStatus.rangeState !== "none" && (
                              <span
                                className={`shrink-0 font-mono text-[11px] ${
                                  liveStatus.rangeState === "in_range"
                                    ? "text-up"
                                    : "text-amber-300"
                                }`}
                              >
                                ·{" "}
                                {liveStatus.rangeState === "in_range"
                                  ? t("Trong khung", "In range")
                                  : liveStatus.rangeState === "unknown" ? t("Chưa có giá", "Price unavailable")
                                  : t("Ngoài khung", "Out of range")}
                              </span>
                            )}
                          </div>

                          <div className="flex shrink-0 items-center gap-1.5">
                            <span
                              data-testid={`portfolio-workflow-price-${run.id}`}
                              className="font-mono text-[11.5px] font-semibold tabular-nums text-zinc-100"
                            >
                              {formatUsdExact(run.capitalUsd)}
                            </span>
                            {isExpanded ? (
                              <ChevronDown
                                className="h-3.5 w-3.5 shrink-0 text-zinc-400"
                                aria-hidden="true"
                              />
                            ) : (
                              <ChevronRight
                                className="h-3.5 w-3.5 shrink-0 text-zinc-500 transition-colors group-hover:text-zinc-300"
                                aria-hidden="true"
                              />
                            )}
                          </div>
                        </button>

                        {isExpanded && (
                          <div
                            id={strategyDrawerId}
                            data-testid={`portfolio-workflow-detail-${run.id}`}
                            className="space-y-2.5 border-t border-border/60 bg-surface-2/35 px-3 py-2.5"
                          >
                            {/* Key Strategy Metrics */}
                            <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 rounded-[var(--radius-control)] border border-border/70 bg-surface-0/80 px-3 py-2 font-mono text-[11px] tabular-nums">
                              {run.entryPriceUsd > 0 && (
                                <div className="flex flex-col">
                                  <span className="font-sans text-[10px] text-zinc-500">
                                    {t(`Giá ${run.baseSymbol}`, `${run.baseSymbol} Price`)}
                                  </span>
                                  <span className="text-zinc-200">
                                    {formatPositionPrice(run.entryPriceUsd)} →{" "}
                                    {liveStatus.livePriceUsd == null ? "—" : formatPositionPrice(liveStatus.livePriceUsd)}{" "}
                                    {priceDeltaPct !== null && <span className={priceDeltaTone}>
                                      ({formatSignedPct(priceDeltaPct)})
                                    </span>}
                                  </span>
                                </div>
                              )}
                              {run.lowerPriceUsd && run.upperPriceUsd && (
                                <div className="flex flex-col">
                                  <span className="font-sans text-[10px] text-zinc-500">
                                    {t("Khung giá", "Price Range")}
                                  </span>
                                  <span className="text-zinc-200">
                                    {formatTokenPrice(run.lowerPriceUsd)} –{" "}
                                    {formatTokenPrice(run.upperPriceUsd)}
                                  </span>
                                </div>
                              )}
                              <div className="flex flex-col">
                                <span className="font-sans text-[10px] text-zinc-500">
                                  {t("Tiến độ", "Progress")}
                                </span>
                                <span className="text-zinc-200">
                                  {liveStatus.completedSteps}/{liveStatus.totalSteps}{" "}
                                  {t("bước", "steps")} ·{" "}
                                  {run.executionMode === "batch"
                                    ? t("Chạy 1 lần", "Batch")
                                    : t("Từng bước", "Step-by-step")}
                                </span>
                              </div>
                            </div>

                            {/* Step-by-Step Breakdown */}
                            {run.steps.length > 0 && (
                              <div className="divide-y divide-border/60 overflow-hidden rounded-[var(--radius-control)] border border-border/70 bg-surface-0/75">
                                {run.steps.map((st) => {
                                  const stepTitle = isVi
                                    ? st.titleVi || st.titleEn
                                    : st.titleEn || st.titleVi;
                                  const stepSummary = isVi
                                    ? st.summaryVi || st.summaryEn
                                    : st.summaryEn || st.summaryVi;
                                  const isDone = st.state === "executed";
                                  const isBad =
                                    st.state === "blocked" || st.state === "error";
                                  const stateLabel = isDone
                                    ? t("Đã chạy", "Done")
                                    : st.state === "simulated"
                                      ? t("Đã thử", "Checked")
                                      : st.state === "blocked"
                                        ? t("Bị chặn", "Blocked")
                                        : st.state === "error"
                                          ? t("Lỗi", "Error")
                                          : t("Chưa chạy", "Pending");

                                  return (
                                    <div
                                      key={st.stepId}
                                      className="flex flex-wrap items-start justify-between gap-2 px-2.5 py-1.5 text-[11px]"
                                    >
                                      <div className="flex min-w-0 flex-1 items-start gap-2">
                                        {isDone ? (
                                          <CheckCircle2
                                            className="mt-0.5 h-3.5 w-3.5 shrink-0 text-up"
                                            aria-hidden="true"
                                          />
                                        ) : isBad ? (
                                          <AlertTriangle
                                            className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300"
                                            aria-hidden="true"
                                          />
                                        ) : (
                                          <Circle
                                            className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-600"
                                            aria-hidden="true"
                                          />
                                        )}
                                        <div className="min-w-0">
                                          <div className="font-medium text-zinc-200">
                                            <span className="mr-1.5 font-mono text-[10px] text-zinc-500">
                                              B{st.stepNumber}
                                            </span>
                                            <span>{stepTitle}</span>
                                          </div>
                                          {stepSummary && (
                                            <div className="mt-0.5 text-[10.5px] text-zinc-400">
                                              {stepSummary}
                                            </div>
                                          )}
                                        </div>
                                      </div>

                                      <div className="flex shrink-0 items-center gap-2 font-mono text-[10.5px] tabular-nums">
                                        {st.amountUsd > 0 && (
                                          <span className="text-zinc-300">
                                            {formatUsdExact(st.amountUsd)}
                                          </span>
                                        )}
                                        <span
                                          className={`rounded border px-1.5 py-0.2 font-sans text-[10px] font-medium ${
                                            isDone
                                              ? "border-up/30 bg-up/10 text-up"
                                              : isBad
                                                ? "border-amber-400/35 bg-amber-400/10 text-amber-300"
                                                : "border-border bg-surface-2 text-zinc-400"
                                          }`}
                                        >
                                          {stateLabel}
                                        </span>
                                        {st.txSignature && (
                                          <a
                                            href={`https://solscan.io/tx/${st.txSignature}`}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="inline-flex items-center gap-0.5 text-accent hover:underline"
                                          >
                                            <span>Tx</span>
                                            <ExternalLink
                                              className="h-2.5 w-2.5"
                                              aria-hidden="true"
                                            />
                                          </a>
                                        )}
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            )}

                            {/* Intentional Action Bar */}
                            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                              <div className="flex flex-wrap items-center gap-1.5">
                                {linkedTargetNode ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      requestFocusNode(linkedTargetNode.id)
                                    }
                                    className="inline-flex h-6 items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-2 px-2.5 text-[11px] font-medium text-zinc-100 transition-colors hover:border-zinc-500 hover:bg-surface-3 hover:text-white"
                                  >
                                    <span>
                                      {t("Mở tab chiến lược", "Open strategy tab")}
                                    </span>
                                    <ArrowRight
                                      className="h-3 w-3"
                                      aria-hidden="true"
                                    />
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const stepHints = run.steps
                                        .filter((s) => s.protocol !== "solana-audit")
                                        .map((s) =>
                                          isVi
                                            ? s.titleVi || s.titleEn
                                            : s.titleEn || s.titleVi
                                        )
                                        .slice(0, 4)
                                        .join(" → ");
                                      const reopenPrompt = isVi
                                        ? `Mở lại phân tích chiến lược "${localizedRunTitle}" với vốn $${Math.round(run.capitalUsd).toLocaleString("en-US")}${stepHints ? ` (${stepHints})` : ""} kèm các bước thực thi.`
                                        : `Reopen strategy "${localizedRunTitle}" with $${Math.round(run.capitalUsd).toLocaleString("en-US")} capital${stepHints ? ` (${stepHints})` : ""} and execution steps.`;
                                      onRunAiPrompt(reopenPrompt);
                                    }}
                                    className="inline-flex h-6 items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-2 px-2.5 text-[11px] font-medium text-zinc-100 transition-colors hover:border-zinc-500 hover:bg-surface-3 hover:text-white"
                                  >
                                    <RotateCcw
                                      className="h-3 w-3"
                                      aria-hidden="true"
                                    />
                                    <span>
                                      {t("Mở lại phân tích", "Reopen strategy")}
                                    </span>
                                  </button>
                                )}

                                {chartPoolAddr && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onOpenPoolChart(chartPoolAddr, run.baseSymbol)
                                    }
                                    className="inline-flex h-6 items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-0 px-2 text-[11px] font-medium text-zinc-300 transition-colors hover:border-zinc-500 hover:text-white"
                                  >
                                    <BarChart2
                                      className="h-3 w-3"
                                      aria-hidden="true"
                                    />
                                    <span>{t("Biểu đồ", "Chart")}</span>
                                  </button>
                                )}
                              </div>

                              {run.status !== "closed" ? (
                                <button
                                  type="button"
                                  onClick={() => editRun("close", run.id)}
                                  className="inline-flex h-6 items-center rounded-[var(--radius-control)] border border-border bg-surface-0 px-2 text-[11px] font-medium text-zinc-400 transition-colors hover:border-down/50 hover:text-down"
                                >
                                  {t("Đóng chiến lược", "Close strategy")}
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  aria-label={t("Xóa chiến lược", "Remove strategy")}
                                  onClick={() => editRun("remove", run.id)}
                                  className="inline-flex h-6 items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-0 px-2 text-[11px] font-medium text-zinc-400 transition-colors hover:border-down/50 hover:text-down"
                                >
                                  <X className="h-3 w-3" aria-hidden="true" />
                                  <span>{t("Xóa", "Remove")}</span>
                                </button>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Row 5: Progressive 3-Column History Table */}
            <div
              data-testid="portfolio-order-history"
              className="shrink-0 overflow-hidden rounded-[var(--radius-panel)] border border-border bg-surface-1"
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
                <div>
                  {filteredLiveTrades.length > 0 ? (
                    <>
                      <div
                        tabIndex={0}
                        role="region"
                        aria-label={t(
                          "Bảng lịch sử lệnh ví thật",
                          "Live wallet order history table"
                        )}
                        data-testid="live-order-history-table"
                        className="max-h-[340px] overflow-y-auto daneon-scroll"
                      >
                        <table className="w-full border-collapse text-left font-mono text-[11px] tabular-nums">
                          <thead className="sticky top-0 z-10 bg-surface-1 font-sans text-[10.5px] uppercase text-zinc-400">
                            <tr className="border-b border-border">
                              <th scope="col" className="whitespace-nowrap px-3 py-1.5 font-medium">
                                {t("Thời gian", "Time")}
                              </th>
                              <th scope="col" className="w-full px-2 py-1.5 font-medium">
                                {t("Lệnh & Chi tiết", "Order & Details")}
                              </th>
                              <th scope="col" className="whitespace-nowrap px-3 py-1.5 text-right font-medium">
                                {t("Giá trị", "Value")}
                              </th>
                            </tr>
                          </thead>
                          <tbody>
                            {visibleLiveTrades.map((tr: LiveTradeRecord, idx) => {
                              const isExpanded = expandedTradeId === tr.id;
                              const isLast = idx === visibleLiveTrades.length - 1;
                              const drawerId = `portfolio-live-trade-${idx}`;
                              const unitPrice = hasUsdcFill(tr) ? computeTradeUnitPrice(tr) : null;
                              const mismatch = receiptMismatch(tr);
                              const routeStr =
                                tr.routeLabels.length > 0
                                  ? tr.routeLabels.slice(0, 3).join(" → ")
                                  : "Jupiter Direct";
                              const statusTone = mismatch ? "border-down/35 bg-down/10 text-down" :
                                tr.confirmationStatus === "finalized" ||
                                tr.confirmationStatus === "confirmed"
                                  ? "border-up/35 bg-up/10 text-up"
                                  : tr.confirmationStatus === "failed"
                                    ? "border-down/35 bg-down/10 text-down"
                                    : "border-amber-400/35 bg-amber-400/10 text-amber-300";

                              const toggleTrade = () =>
                                setExpandedTradeId((cur) => (cur === tr.id ? null : tr.id));

                              return (
                                <Fragment key={tr.id}>
                                  <tr
                                    tabIndex={0}
                                    aria-expanded={isExpanded}
                                    aria-controls={drawerId}
                                    onClick={toggleTrade}
                                    onKeyDown={(e) => {
                                      if (e.key === "Enter" || e.key === " ") {
                                        e.preventDefault();
                                        toggleTrade();
                                      }
                                    }}
                                    className={`group cursor-pointer transition-colors ${
                                      isExpanded
                                        ? "bg-surface-2/45"
                                        : `hover:bg-surface-2/50 ${isLast ? "" : "border-b border-border"}`
                                    }`}
                                  >
                                    <td
                                      title={formatOrderTime(tr.timestamp, locale)}
                                      className="whitespace-nowrap px-3 py-2 text-zinc-400"
                                    >
                                      {formatOrderTimeCompact(tr.timestamp, locale)}
                                    </td>
                                    <td className="px-2 py-2 text-zinc-200">
                                      <div className="flex flex-wrap items-center gap-1.5">
                                        <span
                                          className={`shrink-0 rounded border px-1.5 py-0.2 font-sans text-[9.5px] font-semibold ${
                                            tr.side === "buy"
                                              ? "border-up/35 bg-up/10 text-up"
                                              : "border-down/35 bg-down/10 text-down"
                                          }`}
                                        >
                                          {tr.side === "buy" ? t("MUA", "BUY") : t("BÁN", "SELL")}
                                        </span>
                                        <CoinIcon
                                          symbol={
                                            tr.symbol ||
                                            (tr.side === "buy" ? tr.outSymbol : tr.inSymbol)
                                          }
                                          mint={tr.mint}
                                          imageUrl={getMintImageUrl(tr.mint)}
                                          size={16}
                                        />
                                        <span className="min-w-0 break-words">
                                          {mismatch && <strong className="text-down">{t("Lệch lệnh · ", "Mismatch · ")}</strong>}
                                          {tr.receipt ? t("Đối soát · ", "On-chain · ") : t("Báo giá · ", "Quote · ")}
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
                                        </span>
                                      </div>
                                    </td>
                                    <td className="whitespace-nowrap px-3 py-2 text-right font-semibold text-zinc-100">
                                      <span className="inline-flex items-center justify-end gap-1.5">
                                        <span>{tr.notionalUsd > 0 ? (hasUsdcFill(tr) ? "" : "≈") + formatUsdExact(tr.notionalUsd) : "—"}</span>
                                        {isExpanded ? (
                                          <ChevronDown
                                            className="h-3.5 w-3.5 shrink-0 text-zinc-400"
                                            aria-hidden="true"
                                          />
                                        ) : (
                                          <ChevronRight
                                            className="h-3.5 w-3.5 shrink-0 text-zinc-500 transition-colors group-hover:text-zinc-300"
                                            aria-hidden="true"
                                          />
                                        )}
                                      </span>
                                    </td>
                                  </tr>

                                  {isExpanded && (
                                    <tr
                                      id={drawerId}
                                      className={`bg-surface-2/40 ${isLast ? "" : "border-b border-border"}`}
                                    >
                                      <td colSpan={3} className="px-3 pt-1 pb-2.5">
                                        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-[var(--radius-control)] border border-border/70 bg-surface-0/75 px-3 py-2 text-[11px]">
                                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
                                            <div className="flex flex-col">
                                              <span className="font-sans text-[10px] text-zinc-500">
                                                {t("Giá khớp (USDC)", "Fill price (USDC)")}
                                              </span>
                                              <span className="text-zinc-200">
                                                {unitPrice !== null ? formatPositionPrice(unitPrice).replace(/^\$/, "") : "—"}
                                              </span>
                                            </div>
                                            <div className="flex flex-col">
                                              <span className="font-sans text-[10px] text-zinc-500">
                                                {t("Tác động dự kiến", "Quoted impact")}
                                              </span>
                                              <span className="text-zinc-200">
                                                {tr.priceImpactPct.toFixed(2)}%
                                              </span>
                                            </div>
                                            <div className="flex flex-col">
                                              <span className="font-sans text-[10px] text-zinc-500">
                                                {t("Tuyến", "Route")}
                                              </span>
                                              <span className="font-sans text-zinc-300">
                                                {routeStr}
                                              </span>
                                            </div>
                                            <div className="flex flex-col">
                                              <span className="font-sans text-[10px] text-zinc-500">
                                                {t("Trạng thái", "Status")}
                                              </span>
                                              <span
                                                className={`mt-0.5 inline-flex w-fit rounded border px-1.5 py-0.2 font-sans text-[10px] font-semibold ${statusTone}`}
                                              >
                                                {formatLiveOrderStatus(tr.confirmationStatus, isVi)}
                                              </span>
                                            </div>
                                            {tr.receipt?.feeLamports != null && (
                                              <div className="flex flex-col">
                                                <span className="font-sans text-[10px] text-zinc-500">
                                                  {t("Phí mạng", "Network fee")}
                                                </span>
                                                <span>{tr.receipt.feeLamports.toLocaleString("en-US")} lamports</span>
                                              </div>
                                            )}
                                            {(tr.mainnetSlot !== null || tr.unitsConsumed !== null) && (
                                              <div className="flex flex-col">
                                                <span className="font-sans text-[10px] text-zinc-500">
                                                  Slot / CU
                                                </span>
                                                <span className="text-zinc-400">
                                                  {tr.mainnetSlot !== null
                                                    ? `#${tr.mainnetSlot.toLocaleString("en-US")}`
                                                    : "—"}
                                                  {tr.unitsConsumed !== null
                                                    ? ` · ${tr.unitsConsumed.toLocaleString("en-US")} CU`
                                                    : ""}
                                                </span>
                                              </div>
                                            )}
                                          </div>
                                          <a
                                            href={`https://solscan.io/tx/${tr.signature}`}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            onClick={(e) => e.stopPropagation()}
                                            className="inline-flex h-6 shrink-0 items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-2 px-2 font-sans text-[11px] font-medium text-zinc-200 transition-colors hover:border-zinc-500 hover:text-white"
                                          >
                                            <span>Solscan</span>
                                            <ExternalLink className="h-3 w-3" aria-hidden="true" />
                                          </a>
                                        </div>
                                      </td>
                                    </tr>
                                  )}
                                </Fragment>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                      {activeHistoryTotal > HISTORY_INITIAL_VISIBLE && (
                        <div className="border-t border-border bg-surface-2/35 px-3 py-1.5 text-center">
                          <button
                            type="button"
                            onClick={() => setShowAllHistory((v) => !v)}
                            className="text-[11px] font-medium text-zinc-400 transition-colors hover:text-zinc-100"
                          >
                            {showAllHistory
                              ? t("Thu gọn", "Show less")
                              : t(
                                  `Xem thêm (${activeHistoryTotal - HISTORY_INITIAL_VISIBLE})`,
                                  `Show more (${activeHistoryTotal - HISTORY_INITIAL_VISIBLE})`
                                )}
                          </button>
                        </div>
                      )}
                    </>
                  ) : (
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
                  {t("Chưa có lệnh nào.", "No orders yet.")}
                </div>
              ) : (
                <>
                  <div
                    tabIndex={0}
                    role="region"
                    aria-label={t("Bảng lịch sử giao dịch", "Recent order history table")}
                    className="max-h-[340px] overflow-y-auto daneon-scroll"
                  >
                    <table className="w-full border-collapse text-left font-mono text-[11px] tabular-nums">
                      <thead className="sticky top-0 z-10 bg-surface-1 font-sans text-[10.5px] uppercase text-zinc-400">
                        <tr className="border-b border-border">
                          <th scope="col" className="whitespace-nowrap px-3 py-1.5 font-medium">
                            {t("Thời gian", "Time")}
                          </th>
                          <th scope="col" className="w-full px-2 py-1.5 font-medium">
                            {t("Lệnh & Chi tiết", "Order & Details")}
                          </th>
                          <th scope="col" className="whitespace-nowrap px-3 py-1.5 text-right font-medium">
                            {t("Giá trị", "Value")}
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {visibleDemoTrades.map((tr: PaperTradeRecord, idx) => {
                          const isExpanded = expandedTradeId === tr.id;
                          const isLast = idx === visibleDemoTrades.length - 1;
                          const drawerId = `portfolio-demo-trade-${idx}`;
                          const unitPrice = computeTradeUnitPrice(tr);
                          const routeStr =
                            tr.routeLabels.length > 0
                              ? tr.routeLabels.slice(0, 3).join(" → ")
                              : tr.demoReceipt ? "DeFi" : "—";
                          const toggleTrade = () =>
                            setExpandedTradeId((cur) => (cur === tr.id ? null : tr.id));

                          return (
                            <Fragment key={tr.id}>
                              <tr
                                tabIndex={0}
                                aria-expanded={isExpanded}
                                aria-controls={drawerId}
                                onClick={toggleTrade}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter" || e.key === " ") {
                                    e.preventDefault();
                                    toggleTrade();
                                  }
                                }}
                                title={t(
                                  "Nhấn để xem chi tiết lệnh",
                                  "Click to toggle order details"
                                )}
                                className={`group cursor-pointer transition-colors ${
                                  isExpanded
                                    ? "bg-surface-2/45"
                                    : `hover:bg-surface-2/50 ${isLast ? "" : "border-b border-border"}`
                                }`}
                              >
                                <td
                                  title={formatOrderTime(tr.timestamp, locale)}
                                  className="whitespace-nowrap px-3 py-2 text-zinc-400"
                                >
                                  {formatOrderTimeCompact(tr.timestamp, locale)}
                                </td>
                                <td className="px-2 py-2 text-zinc-200">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    {tr.demoReceipt ? (
                                      <span className="min-w-0 break-words">
                                        <strong className="mr-1 text-zinc-400">DeFi</strong>
                                        {describeDemoReceipt(tr.demoReceipt, isVi)}
                                      </span>
                                    ) : <>
                                      <span
                                        className={`shrink-0 rounded border px-1.5 py-0.2 font-sans text-[9.5px] font-semibold ${
                                          tr.side === "buy"
                                            ? "border-up/35 bg-up/10 text-up"
                                            : "border-down/35 bg-down/10 text-down"
                                        }`}
                                      >
                                        {tr.inSymbol !== "USDC" && tr.outSymbol !== "USDC" ? t("ĐỔI", "SWAP") :
                                          tr.side === "buy" ? t("MUA", "BUY") : t("BÁN", "SELL")}
                                      </span>
                                      <CoinIcon
                                        symbol={
                                          tr.symbol ||
                                          (tr.side === "buy" ? tr.outSymbol : tr.inSymbol)
                                        }
                                        mint={tr.mint}
                                        imageUrl={getMintImageUrl(tr.mint)}
                                        size={16}
                                      />
                                      <span className="min-w-0 break-words">
                                        {tr.inAmountUi.toLocaleString("en-US", {
                                          maximumFractionDigits: 18,
                                        })}{" "}
                                        {tr.inSymbol} →{" "}
                                        <strong className="text-zinc-50">
                                          {tr.outAmountUi.toLocaleString("en-US", {
                                            maximumFractionDigits: 18,
                                          })}{" "}
                                          {tr.outSymbol}
                                        </strong>
                                      </span>
                                    </>}
                                  </div>
                                </td>
                                <td className="whitespace-nowrap px-3 py-2 text-right text-zinc-100">
                                  <div className="inline-flex items-center justify-end gap-1.5">
                                    <div className="text-right">
                                      <div className="font-semibold">
                                        {formatUsdExact(tr.notionalUsd)}
                                      </div>
                                      {typeof tr.realizedPnlUsd === "number" &&
                                        (() => {
                                          const trPnl = formatPnlDisplay(tr.realizedPnlUsd);
                                          return (
                                            <div className={`text-[10px] ${trPnl.toneClass}`}>
                                              {trPnl.usdText}
                                            </div>
                                          );
                                        })()}
                                    </div>
                                    {isExpanded ? (
                                      <ChevronDown
                                        className="h-3.5 w-3.5 shrink-0 text-zinc-400"
                                        aria-hidden="true"
                                      />
                                    ) : (
                                      <ChevronRight
                                        className="h-3.5 w-3.5 shrink-0 text-zinc-500 transition-colors group-hover:text-zinc-300"
                                        aria-hidden="true"
                                      />
                                    )}
                                  </div>
                                </td>
                              </tr>

                              {isExpanded && (
                                <tr
                                  id={drawerId}
                                  className={`bg-surface-2/40 ${isLast ? "" : "border-b border-border"}`}
                                >
                                  <td colSpan={3} className="px-3 pt-1 pb-2.5">
                                    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-[var(--radius-control)] border border-border/70 bg-surface-0/75 px-3 py-2 text-[11px]">
                                      <div className="flex flex-col">
                                        <span className="font-sans text-[10px] text-zinc-500">
                                          {t("Giá khớp", "Fill Price")}
                                        </span>
                                        <span className="text-zinc-200">
                                          {unitPrice !== null ? formatPositionPrice(unitPrice) : "—"}
                                        </span>
                                      </div>
                                      <div className="flex flex-col">
                                        <span className="font-sans text-[10px] text-zinc-500">
                                          {t("Trượt giá", "Impact")}
                                        </span>
                                        <span className="text-zinc-200">
                                          {tr.demoReceipt ? "—" : `${tr.priceImpactPct.toFixed(2)}%`}
                                        </span>
                                      </div>
                                      <div className="flex flex-col">
                                        <span className="font-sans text-[10px] text-zinc-500">
                                          {t("Tuyến", "Route")}
                                        </span>
                                        <span className="font-sans text-zinc-300">
                                          {routeStr}
                                        </span>
                                      </div>
                                      <div className="flex flex-col">
                                        <span className="font-sans text-[10px] text-zinc-500">
                                          {t("Trạng thái", "Status")}
                                        </span>
                                        <span className="mt-0.5 inline-flex w-fit rounded border border-up/35 bg-up/10 px-1.5 py-0.2 font-sans text-[10px] font-semibold text-up">
                                          {tr.demoReceipt ? t("Đã ghi sổ", "Booked") : t("Đã khớp", "Filled")}
                                        </span>
                                      </div>
                                      {(tr.mainnetSlot !== null || tr.unitsConsumed !== null) && (
                                        <div className="flex flex-col">
                                          <span className="font-sans text-[10px] text-zinc-500">
                                            Slot / CU
                                          </span>
                                          <span className="text-zinc-400">
                                            {tr.mainnetSlot !== null
                                              ? `#${tr.mainnetSlot.toLocaleString("en-US")}`
                                              : "—"}
                                            {tr.unitsConsumed !== null
                                              ? ` · ${tr.unitsConsumed.toLocaleString("en-US")} CU`
                                              : ""}
                                          </span>
                                        </div>
                                      )}
                                    </div>
                                  </td>
                                </tr>
                              )}
                            </Fragment>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  {activeHistoryTotal > HISTORY_INITIAL_VISIBLE && (
                    <div className="border-t border-border bg-surface-2/35 px-3 py-1.5 text-center">
                      <button
                        type="button"
                        onClick={() => setShowAllHistory((v) => !v)}
                        className="text-[11px] font-medium text-zinc-400 transition-colors hover:text-zinc-100"
                      >
                        {showAllHistory
                          ? t("Thu gọn", "Show less")
                          : t(
                              `Xem thêm (${activeHistoryTotal - HISTORY_INITIAL_VISIBLE})`,
                              `Show more (${activeHistoryTotal - HISTORY_INITIAL_VISIBLE})`
                            )}
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Row 6 (Bottom): Interactive SVG Donut / Pie Chart (Asset Allocation) */}
            <div
              data-testid="portfolio-allocation-bar"
              className="shrink-0 overflow-hidden rounded-[var(--radius-panel)] border border-border bg-surface-1"
            >
              <div className="flex items-center justify-between gap-2 border-b border-border bg-surface-2 px-3 py-1.5">
                <span className="text-xs font-semibold text-zinc-100">
                  {t("Phân bổ tài sản", "Asset Allocation")}
                </span>
                <span
                  data-testid="portfolio-total-pct"
                  className="font-mono text-[11px] tabular-nums text-zinc-400"
                >
                  {noValuation ? "—" : totalPctSum.toFixed(1) + "%"}
                </span>
              </div>

              {snapshot.rows.length === 0 ? (
                <div className="px-3 py-5 text-center text-xs text-zinc-400">
                  {emptyHoldingsLabel}
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-center gap-7 px-4 py-3.5 @[520px]:justify-start">
                  {/* Interactive SVG Donut */}
                  <div className="relative h-[156px] w-[156px] shrink-0">
                    <svg
                      width={156}
                      height={156}
                      viewBox="0 0 160 160"
                      role="img"
                      aria-label={t(
                        `Biểu đồ phân bổ ${snapshot.rows.length} tài sản`,
                        `Asset allocation donut chart for ${snapshot.rows.length} assets`
                      )}
                      className="block overflow-visible"
                    >
                      <circle
                        cx={80}
                        cy={80}
                        r={DONUT_RADIUS}
                        fill="none"
                        stroke="var(--surface-3)"
                        strokeWidth={18}
                      />
                      <g transform="rotate(-90 80 80)">
                        {donutSegments.map((seg) => {
                          const isHovered = hoveredDonutKey === seg.key;
                          const isDimmed = Boolean(hoveredDonutKey && !isHovered);
                          return (
                            <circle
                              key={seg.key}
                              cx={80}
                              cy={80}
                              r={DONUT_RADIUS}
                              fill="none"
                              stroke={seg.row.color}
                              strokeWidth={isHovered ? 22 : 18}
                              strokeDasharray={`${seg.dashLen} ${DONUT_CIRCUMFERENCE - seg.dashLen}`}
                              strokeDashoffset={seg.dashOffset}
                              strokeLinecap="butt"
                              opacity={isDimmed ? 0.38 : 1}
                              onMouseEnter={() => setHoveredDonutKey(seg.key)}
                              onMouseLeave={() => setHoveredDonutKey(null)}
                              className="cursor-pointer transition-[stroke-width,opacity] duration-150"
                            >
                              <title>
                                {`${seg.row.symbol}: ${seg.row.weightPct.toFixed(1)}% (${formatUsdExact(seg.row.valueUsd)})`}
                              </title>
                            </circle>
                          );
                        })}
                      </g>
                    </svg>

                    {/* Donut Center Readout */}
                    <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-5 text-center">
                      {activeDonutSegment ? (
                        <>
                          <span className="max-w-[82px] truncate text-[11px] font-semibold text-zinc-200">
                            {activeDonutSegment.row.symbol
                              .replace(/\s*\([^)]*\)\s*/g, "")
                              .trim() || activeDonutSegment.row.symbol}
                          </span>
                          <span className="mt-0.5 font-mono text-[15px] leading-tight font-bold tabular-nums text-zinc-50">
                            {activeDonutSegment.row.weightPct.toFixed(1)}%
                          </span>
                          <span className="mt-0.5 font-mono text-[10.5px] tabular-nums text-zinc-400">
                            {activeDonutSegment.row.valueUsd >= 100_000
                              ? formatUsdCompact(activeDonutSegment.row.valueUsd)
                              : formatUsdExact(activeDonutSegment.row.valueUsd)}
                          </span>
                        </>
                      ) : (
                        <>
                          <span className="text-[10.5px] font-medium text-zinc-400">
                            {t("Tổng", "Total")}
                          </span>
                          <span className="mt-0.5 font-mono text-[14px] leading-tight font-semibold tabular-nums text-zinc-50">
                            {snapshot.totalEquityUsd >= 100_000
                              ? formatUsdCompact(snapshot.totalEquityUsd)
                              : formatUsdExact(snapshot.totalEquityUsd)}
                          </span>
                          <span className="mt-0.5 text-[10.5px] text-zinc-400">
                            {t(
                              `${snapshot.rows.length} tài sản`,
                              `${snapshot.rows.length} ${snapshot.rows.length === 1 ? "asset" : "assets"}`
                            )}
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Interactive Legend (compact width right next to donut — zero 700px canyon) */}
                  <div
                    data-testid="portfolio-donut-legend"
                    className="flex w-full max-w-[380px] min-w-[220px] flex-1 flex-col gap-0.5"
                  >
                    {donutSegments.map((seg) => {
                      const isHovered = hoveredDonutKey === seg.key;
                      const isDimmed = Boolean(hoveredDonutKey && !isHovered);
                      return (
                        <button
                          key={seg.key}
                          type="button"
                          onMouseEnter={() => setHoveredDonutKey(seg.key)}
                          onMouseLeave={() => setHoveredDonutKey(null)}
                          onFocus={() => setHoveredDonutKey(seg.key)}
                          onBlur={() => setHoveredDonutKey(null)}
                          onClick={() =>
                            setHoveredDonutKey((cur) => (cur === seg.key ? null : seg.key))
                          }
                          className={`flex w-full items-center justify-between gap-2 rounded-[var(--radius-control)] border px-2 py-1.5 text-left transition-colors ${
                            isHovered
                              ? "border-border bg-surface-2"
                              : isDimmed
                                ? "border-transparent opacity-55 hover:opacity-100"
                                : "border-transparent hover:bg-surface-2/60"
                          }`}
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <CoinIcon
                              symbol={seg.row.symbol}
                              mint={seg.row.mint}
                              imageUrl={getMintImageUrl(seg.row.mint)}
                              fallbackColor={seg.row.color}
                              size={18}
                            />
                            <span
                              className="h-2 w-2 shrink-0 rounded-full"
                              style={{ backgroundColor: seg.row.color }}
                              aria-hidden="true"
                            />
                            <span className="truncate font-sans text-xs font-medium text-zinc-100">
                              {seg.row.symbol}
                            </span>
                          </span>
                          <span className="flex shrink-0 items-center gap-3 font-mono tabular-nums">
                            <span className="text-xs font-semibold text-zinc-100">
                              {seg.row.weightPct.toFixed(1)}%
                            </span>
                            <span className="min-w-[68px] text-right text-[11px] text-zinc-400">
                              {seg.row.valueUsd >= 100_000
                                ? formatUsdCompact(seg.row.valueUsd)
                                : formatUsdExact(seg.row.valueUsd)}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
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
