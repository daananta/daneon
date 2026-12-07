"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  CornerDownLeft,
  Layers,
  Loader2,
  PieChart,
  Search,
  Sparkles,
  Terminal,
  TrendingUp,
  Wallet,
  X,
} from "lucide-react";
import {
  SLASH_COMMAND_CATALOG,
  parseSlashCommand,
  type ParsedSlashCommand,
} from "@/lib/commands";
import {
  formatSignedPct,
  formatTokenPrice,
  formatUsdCompact,
} from "@/lib/format";
import { useLanguage } from "@/lib/i18n";
import { useLiveMintTick } from "@/lib/live-tick-hub";
import { shortenSolanaAddress } from "@/lib/solana-wallet-client";
import type { SolanaPool } from "@/lib/types";
import { useWorkbenchStore } from "@/store/workbenchStore";

export interface NewTabPanelProps {
  nodeId: string;
  pools: SolanaPool[];
  activePool: SolanaPool | null;
  walletAddress?: string | null;
  aiRunning?: boolean;
  isPendingAiTarget?: boolean;
  onSelectCoin: (pool: SolanaPool) => void;
  onRunSlashCommand: (cmd: ParsedSlashCommand) => void;
  onRunPrompt: (prompt: string) => void;
  onOpenPortfolioTab?: () => void;
}

const BASE58_MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const CURATED_SYMBOL_PRIORITY = [
  "SOL",
  "WETH",
  "ETH",
  "CBBTC",
  "WBTC",
  "JUP",
  "NVDAX",
  "PAXG",
  "ZEC",
  "PYUSD",
  "USDT",
  "BONK",
  "WIF",
  "RAY",
  "JTO",
] as const;

function symbolPriorityIndex(symbol: string): number {
  const idx = CURATED_SYMBOL_PRIORITY.indexOf(
    symbol.toUpperCase() as (typeof CURATED_SYMBOL_PRIORITY)[number]
  );
  return idx === -1 ? 999 : idx;
}

function isSuspiciousPool(pool: SolanaPool): boolean {
  return Boolean(pool.suspiciousFlags && pool.suspiciousFlags.length > 0);
}

export function NewTabPanel({
  nodeId,
  pools,
  activePool,
  walletAddress = null,
  aiRunning = false,
  isPendingAiTarget = false,
  onSelectCoin,
  onRunSlashCommand,
  onRunPrompt,
  onOpenPortfolioTab,
}: NewTabPanelProps) {
  const { locale, t } = useLanguage();
  const isVi = locale === "vi";
  const coingeckoModeLabel = useWorkbenchStore((s) => s.coingeckoModeLabel);
  const activeLiveTick = useLiveMintTick(
    activePool?.baseMint ?? null,
    activePool?.address ?? null
  );
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);

  const [remoteState, setRemoteState] = useState<{
    query: string;
    pools: SolanaPool[];
    loading: boolean;
  }>({ query: "", pools: [], loading: false });

  const trimmed = query.trim();
  const isSlashQuery = trimmed.startsWith("/");
  const isCoinLikeQuery =
    trimmed.length > 0 &&
    !isSlashQuery &&
    ((trimmed.length <= 12 && !trimmed.includes(" ")) ||
      BASE58_MINT_RE.test(trimmed));

  // Autofocus search bar cleanly on mount (Arc / Raycast instant typing feel)
  useEffect(() => {
    if (isPendingAiTarget && aiRunning) return;
    const frame = requestAnimationFrame(() => {
      inputRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [nodeId, isPendingAiTarget, aiRunning]);

  // Debounced (220ms) live remote search via /api/pools?q=...&preset=top-solana
  useEffect(() => {
    if (trimmed.length < 2 || isSlashQuery) return;
    const controller = new AbortController();
    const currentQuery = trimmed;

    const timer = window.setTimeout(() => {
      setRemoteState((prev) =>
        prev.query === currentQuery && prev.loading
          ? prev
          : { query: currentQuery, pools: prev.query === currentQuery ? prev.pools : [], loading: true }
      );
      const qs = new URLSearchParams({
        q: currentQuery,
        preset: "top-solana",
      });
      fetch(`/api/pools?${qs.toString()}`, { signal: controller.signal })
        .then(async (res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const json = (await res.json()) as { pools?: SolanaPool[] };
          const list = Array.isArray(json.pools) ? json.pools : [];
          if (!controller.signal.aborted) {
            setRemoteState({ query: currentQuery, pools: list, loading: false });
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setRemoteState({ query: currentQuery, pools: [], loading: false });
          }
        });
    }, 220);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [trimmed, isSlashQuery]);

  // 8 curated distinct verified top Solana coins (deduping wrapped BTC duplicates + syncing live tick price)
  const curatedTopCoins = useMemo<SolanaPool[]>(() => {
    const clean = pools.filter((p) => !isSuspiciousPool(p));
    const bestByAssetFamily = new Map<string, SolanaPool>();
    for (const p of clean) {
      const sym = p.baseSymbol.trim().toUpperCase();
      if (!sym) continue;
      // Group duplicate BTC wrappers (cbBTC & WBTC) so Top 8 showcases 8 distinct assets
      const familyKey = sym === "CBBTC" || sym === "WBTC" ? "BTC_WRAP" : sym;
      const existing = bestByAssetFamily.get(familyKey);
      if (!existing || p.volume24hUsd > existing.volume24hUsd) {
        bestByAssetFamily.set(familyKey, p);
      }
    }
    return Array.from(bestByAssetFamily.values())
      .map((p) => {
        if (
          activePool &&
          p.baseMint === activePool.baseMint &&
          activeLiveTick.priceUsd !== null &&
          activeLiveTick.priceUsd > 0
        ) {
          return { ...p, priceUsd: activeLiveTick.priceUsd };
        }
        return p;
      })
      .sort((a, b) => {
        const pa = symbolPriorityIndex(a.baseSymbol);
        const pb = symbolPriorityIndex(b.baseSymbol);
        if (pa !== pb) return pa - pb;
        return b.volume24hUsd - a.volume24hUsd;
      })
      .slice(0, 8);
  }, [pools, activePool, activeLiveTick.priceUsd]);

  // Merge local + remote matched pools (clean pools strictly ahead of suspicious)
  const matchedPools = useMemo<SolanaPool[]>(() => {
    if (!trimmed || isSlashQuery) return [];
    const qLower = trimmed.toLowerCase();
    const byAddr = new Map<string, SolanaPool>();

    for (const p of pools) {
      const hit =
        p.baseSymbol.toLowerCase().includes(qLower) ||
        p.quoteSymbol.toLowerCase().includes(qLower) ||
        p.name.toLowerCase().includes(qLower) ||
        p.baseMint.toLowerCase() === qLower ||
        p.address.toLowerCase() === qLower;
      if (hit) {
        byAddr.set(p.address, p);
      }
    }

    if (remoteState.query === trimmed) {
      for (const p of remoteState.pools) {
        if (!byAddr.has(p.address)) {
          byAddr.set(p.address, p);
        }
      }
    }

    return Array.from(byAddr.values())
      .sort((a, b) => {
        const aSus = isSuspiciousPool(a) ? 1 : 0;
        const bSus = isSuspiciousPool(b) ? 1 : 0;
        if (aSus !== bSus) return aSus - bSus;

        const aExact =
          a.baseSymbol.toLowerCase() === qLower ||
          a.baseMint.toLowerCase() === qLower ||
          a.address.toLowerCase() === qLower
            ? 0
            : a.baseSymbol.toLowerCase().startsWith(qLower)
              ? 1
              : 2;
        const bExact =
          b.baseSymbol.toLowerCase() === qLower ||
          b.baseMint.toLowerCase() === qLower ||
          b.address.toLowerCase() === qLower
            ? 0
            : b.baseSymbol.toLowerCase().startsWith(qLower)
              ? 1
              : 2;
        if (aExact !== bExact) return aExact - bExact;

        return b.volume24hUsd - a.volume24hUsd;
      })
      .slice(0, 6);
  }, [trimmed, isSlashQuery, pools, remoteState]);

  const remoteLoading =
    trimmed.length >= 2 &&
    !isSlashQuery &&
    remoteState.query === trimmed &&
    remoteState.loading;

  const parsedSlash = useMemo(
    () => (isSlashQuery ? parseSlashCommand(trimmed) : null),
    [isSlashQuery, trimmed]
  );

  const filteredSlashCatalog = useMemo(() => {
    if (!isSlashQuery) return [];
    const qLower = trimmed.toLowerCase();
    return SLASH_COMMAND_CATALOG.filter(
      (item) =>
        qLower === "/" ||
        item.command.toLowerCase().includes(qLower) ||
        item.example.toLowerCase().includes(qLower)
    );
  }, [isSlashQuery, trimmed]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!trimmed || aiRunning) return;

    if (isSlashQuery) {
      if (parsedSlash) {
        onRunSlashCommand(parsedSlash);
        return;
      }
      const firstCatalog = filteredSlashCatalog[0];
      if (firstCatalog) {
        const fallbackCmd = parseSlashCommand(firstCatalog.example);
        if (fallbackCmd) {
          onRunSlashCommand(fallbackCmd);
          return;
        }
      }
      return;
    }

    if (isCoinLikeQuery && matchedPools.length > 0) {
      onSelectCoin(matchedPools[0]);
      return;
    }

    onRunPrompt(trimmed);
  };

  if (isPendingAiTarget && aiRunning) {
    return (
      <div
        data-testid="new-tab-ai-loading"
        className="flex h-full w-full items-center justify-center bg-surface-1 px-5 py-6"
      >
        <div className="flex w-full max-w-[460px] flex-col items-center gap-3 rounded-[var(--radius-panel)] border border-border bg-surface-2 px-6 py-7 text-center">
          <div className="flex h-11 w-11 items-center justify-center rounded-full border border-border-focus bg-accent/10 text-accent">
            <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
          </div>
          <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-accent">
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            <span>DaNeon AI</span>
          </div>
          <p className="text-sm font-semibold text-zinc-100">
            {t(
              "DaNeon AI đang phân tích on-chain & dựng Micro-App...",
              "DaNeon AI is analyzing on-chain & building your Micro-App..."
            )}
          </p>
          <p className="text-xs leading-relaxed text-zinc-400">
            {t(
              "Tab này sẽ tự chuyển đổi ngay khi hoàn tất kiểm chứng công thức AST.",
              "This tab will transform in-place once AST math verification finishes."
            )}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="new-tab-panel"
      className="daneon-scroll flex h-full w-full items-center justify-center overflow-y-auto bg-surface-1 px-5 py-6"
    >
      <div className="w-full max-w-[600px] space-y-5">
        {/* Compact Brand Header */}
        <div className="flex flex-col items-center gap-2 text-center">
          <div className="inline-flex items-center gap-2">
            <span className="inline-flex items-baseline gap-1 rounded-[var(--radius-control)] border border-border bg-surface-2 px-2 py-0.5 font-mono text-xs font-semibold text-accent">
              <span className="text-[11px] text-zinc-400">10</span>
              <span>Ne</span>
            </span>
            <h1 className="text-base font-semibold tracking-tight text-zinc-100">
              {t("Mở biểu đồ hoặc hỏi DaNeon AI", "Open a chart or ask DaNeon AI")}
            </h1>
          </div>
        </div>

        {/* Center Arc / Raycast Search & Command Input */}
        <div className="space-y-2">
          <form onSubmit={handleSubmit}>
            <div className="flex items-center gap-2.5 rounded-[var(--radius-panel)] border border-border bg-surface-2 px-3.5 py-2.5 transition-colors focus-within:border-border-focus">
              {isSlashQuery ? (
                <Terminal
                  className="h-4 w-4 shrink-0 text-accent"
                  aria-hidden="true"
                />
              ) : isCoinLikeQuery && matchedPools.length > 0 ? (
                <Search
                  className="h-4 w-4 shrink-0 text-accent"
                  aria-hidden="true"
                />
              ) : trimmed.length > 0 ? (
                <Sparkles
                  className="h-4 w-4 shrink-0 text-accent"
                  aria-hidden="true"
                />
              ) : (
                <Search
                  className="h-4 w-4 shrink-0 text-zinc-400"
                  aria-hidden="true"
                />
              )}

              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape" && query) {
                    e.preventDefault();
                    setQuery("");
                  }
                }}
                data-testid="new-tab-search-input"
                aria-label={t(
                  "Tìm coin, gõ lệnh gạch chéo hoặc hỏi DaNeon AI",
                  "Search coins, type slash commands or ask DaNeon AI"
                )}
                placeholder={t(
                  "Tìm coin (SOL, JUP, NVDAx...) · hỏi AI hoặc gõ /compare, /whale...",
                  "Search coins (SOL, JUP, NVDAx...) · ask AI or type /compare, /whale..."
                )}
                className="min-w-0 flex-1 bg-transparent text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
              />

              {remoteLoading && (
                <Loader2
                  className="h-3.5 w-3.5 shrink-0 animate-spin text-accent"
                  aria-hidden="true"
                />
              )}

              {query && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery("");
                    inputRef.current?.focus();
                  }}
                  aria-label={t("Xóa", "Clear")}
                  className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-zinc-400 transition-colors hover:bg-surface-3 hover:text-zinc-100"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}

              <button
                type="submit"
                disabled={!trimmed || aiRunning}
                aria-label={t("Thực thi", "Run")}
                className="inline-flex h-6 shrink-0 items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 font-mono text-[11px] text-zinc-300 transition-colors hover:border-border-focus hover:bg-surface-3 hover:text-accent disabled:opacity-40"
              >
                <CornerDownLeft className="h-3 w-3" aria-hidden="true" />
              </button>
            </div>
          </form>

          {/* Dynamic Slash Command Preview */}
          {isSlashQuery && (
            <div className="overflow-hidden rounded-[var(--radius-panel)] border border-border bg-surface-2 p-1.5">
              {parsedSlash && (
                <button
                  type="button"
                  onClick={() => onRunSlashCommand(parsedSlash)}
                  className="mb-1 flex w-full items-center justify-between gap-2 rounded-[var(--radius-control)] border border-border-focus bg-accent/10 px-2.5 py-2 text-left text-xs text-zinc-100 transition-colors hover:bg-accent/15"
                >
                  <span className="inline-flex min-w-0 items-center gap-2">
                    <Terminal
                      className="h-3.5 w-3.5 shrink-0 text-accent"
                      aria-hidden="true"
                    />
                    <span className="truncate font-mono font-semibold text-accent">
                      {trimmed}
                    </span>
                  </span>
                  <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-zinc-300">
                    {t("Chạy ngay", "Run")}
                    <ArrowRight className="h-3 w-3" aria-hidden="true" />
                  </span>
                </button>
              )}

              <div className="space-y-0.5">
                {filteredSlashCatalog.map((item) => {
                  const cmd = parseSlashCommand(item.example);
                  return (
                    <button
                      key={item.command}
                      type="button"
                      onClick={() => {
                        if (cmd) {
                          onRunSlashCommand(cmd);
                        } else {
                          setQuery(`${item.command} `);
                          inputRef.current?.focus();
                        }
                      }}
                      className="flex w-full items-center justify-between gap-3 rounded-[var(--radius-control)] px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-surface-3"
                    >
                      <span className="shrink-0 font-mono font-semibold text-accent">
                        {item.example}
                      </span>
                      <span className="truncate text-[11px] text-zinc-400">
                        {isVi ? item.labelVi : item.labelEn}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Dynamic Coin Search + Explicit Ask AI Action */}
          {!isSlashQuery && trimmed.length > 0 && (
            <div className="overflow-hidden rounded-[var(--radius-panel)] border border-border bg-surface-2 p-1.5">
              {matchedPools.length > 0 && (
                <div className="space-y-0.5">
                  {matchedPools.map((pool) => {
                    const sus = isSuspiciousPool(pool);
                    return (
                      <button
                        key={pool.address}
                        type="button"
                        onClick={() => onSelectCoin(pool)}
                        className="flex w-full items-center justify-between gap-2 rounded-[var(--radius-control)] px-2.5 py-2 text-left transition-colors hover:bg-surface-3"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          {pool.baseImageUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={pool.baseImageUrl}
                              alt={pool.baseSymbol}
                              referrerPolicy="no-referrer"
                              className="h-6 w-6 shrink-0 rounded-full border border-border bg-surface-0 object-cover"
                            />
                          ) : (
                            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-border bg-surface-1 font-mono text-[11px] font-semibold text-zinc-300">
                              {pool.baseSymbol.slice(0, 2)}
                            </span>
                          )}
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-xs font-semibold text-zinc-100">
                                {pool.baseSymbol} / {pool.quoteSymbol}
                              </span>
                              {sus && (
                                <span
                                  data-testid="new-tab-spoof-badge"
                                  className="shrink-0 rounded border border-down/40 bg-down/15 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-down"
                                >
                                  {t("⚠ GIẢ MẠO", "⚠ SPOOF")}
                                </span>
                              )}
                            </div>
                            <div className="truncate text-[11px] text-zinc-400">
                              {pool.dexName} · TVL {formatUsdCompact(pool.reserveUsd)}
                            </div>
                          </div>
                        </div>

                        <div className="shrink-0 text-right font-mono tabular-nums">
                          <div className="text-xs font-semibold text-zinc-100">
                            {formatTokenPrice(pool.priceUsd)}
                          </div>
                          <div
                            className={`text-[11px] ${
                              pool.priceChange24h >= 0 ? "text-up" : "text-down"
                            }`}
                          >
                            {formatSignedPct(pool.priceChange24h)}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}

              {trimmed.length >= 3 && (
                <button
                  type="button"
                  data-testid="new-tab-ask-ai-option"
                  onClick={() => onRunPrompt(trimmed)}
                  className={`${
                    matchedPools.length > 0 ? "mt-1 border-t border-border pt-2" : ""
                  } flex w-full items-center justify-between gap-2 rounded-[var(--radius-control)] px-2.5 py-2 text-left text-xs text-zinc-100 transition-colors hover:bg-surface-3`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <Sparkles
                      className="h-3.5 w-3.5 shrink-0 text-accent"
                      aria-hidden="true"
                    />
                    <span className="truncate">
                      <span className="font-semibold text-accent">
                        {t("Hỏi DaNeon AI:", "Ask DaNeon AI:")}
                      </span>{" "}
                      {trimmed}
                    </span>
                  </span>
                  <ArrowRight
                    className="h-3.5 w-3.5 shrink-0 text-zinc-400"
                    aria-hidden="true"
                  />
                </button>
              )}

              {matchedPools.length === 0 && trimmed.length < 3 && !remoteLoading && (
                <div className="px-2.5 py-2 text-[11px] text-zinc-400">
                  {t(
                    "Gõ tiếp để tìm coin Solana hoặc đặt câu hỏi cho DaNeon AI...",
                    "Keep typing to search Solana coins or ask DaNeon AI..."
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* 3 Flagship 1-Click AI Starters + Portfolio Shortcut (Empty Query) */}
        {trimmed.length === 0 && (
          <section className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-medium uppercase tracking-wider text-zinc-400">
              <span>{t("Khởi chạy nhanh AI Micro-App", "1-Click AI Micro-Apps")}</span>
              {onOpenPortfolioTab ? (
                <button
                  type="button"
                  data-testid="newtab-open-portfolio-btn"
                  onClick={onOpenPortfolioTab}
                  className="inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border border-accent/35 bg-accent/10 px-2 py-0.5 font-sans text-[11px] font-semibold normal-case tracking-normal text-accent transition-colors hover:border-accent hover:bg-accent/20"
                >
                  <PieChart className="h-3 w-3 shrink-0" aria-hidden="true" />
                  <span>{t("Mở tab Danh mục", "Open Portfolio Tab")}</span>
                </button>
              ) : (
                <span className="font-mono text-zinc-500">Live · AST Verified</span>
              )}
            </div>
            <div
              data-testid="new-tab-ai-starters"
              className="grid grid-cols-1 gap-2 sm:grid-cols-3"
            >
              {[
                {
                  id: "multi-pool-3k",
                  icon: Layers,
                  title: t(
                    "3 chiến lược $3K (lỗ ≤ $300)",
                    "3 $3K Strategies ($300 Max Loss)"
                  ),
                  subtitle: t(
                    "Crypto LP + PAXG + USDC",
                    "Crypto LP + PAXG + USDC"
                  ),
                  prompt: t(
                    "Tôi có $3,000 muốn kiếm dòng tiền 30 ngày trên Solana nhưng không muốn lỗ quá $300 nếu thị trường sập — tự quét các pool uy tín đề xuất 3 phương án giúp tôi",
                    "I have $3,000 for 30-day cashflow on Solana with a $300 max loss budget on a crash — scan trusted Crypto + RWA pools and propose 3 strategy options"
                  ),
                },
                {
                  id: "backtest-90d",
                  icon: TrendingUp,
                  title: t(
                    "Backtest 90n: LP SOL vs HODL",
                    "90d Backtest: SOL LP vs HODL"
                  ),
                  subtitle: t(
                    "90 nến ngày CoinGecko Pro",
                    "90d CoinGecko Pro OHLCV"
                  ),
                  prompt: t(
                    "Backtest 90 ngày lịch sử thật CoinGecko Pro cho chiến lược LP SOL/USDC ±15% vốn $5,000 so với giữ Spot HODL",
                    "Run a real 90-day CoinGecko Pro historical backtest comparing $5,000 SOL/USDC ±15% CLMM LP vs Spot HODL"
                  ),
                },
                {
                  id: "wallet-surgery",
                  icon: Wallet,
                  title: walletAddress
                    ? t(
                        `Kiểm toán ví (${shortenSolanaAddress(walletAddress)})`,
                        `Wallet Audit (${shortenSolanaAddress(walletAddress)})`
                      )
                    : t(
                        "Kiểm toán & tái cân bằng ví",
                        "Wallet Audit & Rebalance"
                      ),
                  subtitle: t(
                    "Token-2022 · Trước → Sau",
                    "Token-2022 · Before → After"
                  ),
                  prompt: walletAddress
                    ? t(
                        `Kiểm toán & tái cân bằng ví thật ${walletAddress}: kiểm tra Token-2022, trượt giá thoát lệnh Jupiter và mô phỏng tái cân bằng Trước → Sau với Vàng PAXG + USDC`,
                        `Run Wallet Surgery on ${walletAddress}: audit Token-2022 flags, Jupiter exit slippage, and simulate Before → After rebalance with PAXG Gold + USDC`
                      )
                    : t(
                        "Kiểm toán & tái cân bằng ví thật toly.sol: kiểm tra Token-2022, trượt giá thoát lệnh Jupiter và mô phỏng tái cân bằng Trước → Sau với Vàng PAXG + USDC",
                        "Run Wallet Surgery on toly.sol: audit Token-2022 flags, Jupiter exit slippage, and simulate Before → After rebalance with PAXG Gold + USDC"
                      ),
                },
              ].map((starter) => {
                const Icon = starter.icon;
                return (
                  <button
                    key={starter.id}
                    type="button"
                    data-testid={`newtab-starter-${starter.id}`}
                    disabled={aiRunning}
                    onClick={() => onRunPrompt(starter.prompt)}
                    className="group flex flex-col justify-between gap-2 rounded-[var(--radius-panel)] border border-border bg-surface-2 px-3 py-2.5 text-left transition-colors hover:border-accent/50 hover:bg-surface-3 disabled:opacity-50"
                  >
                    <div className="flex items-start gap-2">
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-accent/25 bg-accent/12 text-accent">
                        <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                      </span>
                      <span className="line-clamp-2 text-xs font-semibold leading-snug text-zinc-100">
                        {starter.title}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-1 text-[11px] text-zinc-400">
                      <span className="truncate">{starter.subtitle}</span>
                      <ArrowRight
                        className="h-3 w-3 shrink-0 text-zinc-500 transition-transform group-hover:translate-x-0.5 group-hover:text-accent"
                        aria-hidden="true"
                      />
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {/* Curated Top 8 Verified Solana Coins (Empty Query — Arc/Raycast Minimalist) */}
        {trimmed.length === 0 && curatedTopCoins.length > 0 && (
          <section className="space-y-2">
            <div className="flex items-center justify-between text-[11px] font-medium uppercase tracking-wider text-zinc-400">
              <span>{t("Coin Solana nổi bật", "Top Verified Coins")}</span>
              <span className="font-mono text-zinc-500">{coingeckoModeLabel}</span>
            </div>
            <div
              data-testid="new-tab-top-coins"
              className="grid grid-cols-2 gap-2 sm:grid-cols-4"
            >
              {curatedTopCoins.map((pool) => (
                <button
                  key={pool.address}
                  type="button"
                  onClick={() => onSelectCoin(pool)}
                  className="flex flex-col gap-1.5 rounded-[var(--radius-control)] border border-border bg-surface-2 px-2.5 py-2 text-left transition-colors hover:border-border-focus hover:bg-surface-3"
                >
                  <div className="flex items-center gap-1.5">
                    {pool.baseImageUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={pool.baseImageUrl}
                        alt={pool.baseSymbol}
                        referrerPolicy="no-referrer"
                        className="h-5 w-5 shrink-0 rounded-full border border-border bg-surface-0 object-cover"
                      />
                    ) : (
                      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-border bg-surface-1 font-mono text-[11px] font-semibold text-zinc-300">
                        {pool.baseSymbol.slice(0, 2)}
                      </span>
                    )}
                    <span className="truncate text-xs font-semibold text-zinc-100">
                      {pool.baseSymbol}/{pool.quoteSymbol}
                    </span>
                  </div>
                  <div className="flex items-baseline justify-between gap-1 font-mono tabular-nums">
                    <span className="truncate text-xs font-medium text-zinc-200">
                      {formatTokenPrice(pool.priceUsd)}
                    </span>
                    <span
                      className={`shrink-0 text-[11px] font-medium ${
                        pool.priceChange24h >= 0 ? "text-up" : "text-down"
                      }`}
                    >
                      {formatSignedPct(pool.priceChange24h)}
                    </span>
                  </div>
                </button>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

export default NewTabPanel;
