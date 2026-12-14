"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  CornerDownLeft,
  Loader2,
  Search,
  Terminal,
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
      if (!existing || (p.volume24hUsd ?? -1) > (existing.volume24hUsd ?? -1)) {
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
        return (b.volume24hUsd ?? -1) - (a.volume24hUsd ?? -1);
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

        return (b.volume24hUsd ?? -1) - (a.volume24hUsd ?? -1);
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
        if (parsedSlash.kind === "load" && !parsedSlash.name.trim()) {
          setQuery("/load ");
          inputRef.current?.focus();
          return;
        }
        onRunSlashCommand(parsedSlash);
        return;
      }
      const firstCatalog = filteredSlashCatalog[0];
      if (firstCatalog) {
        if (firstCatalog.command === "/load" || firstCatalog.command === "/save") {
          setQuery(`${firstCatalog.command} `);
          inputRef.current?.focus();
          return;
        }
        const fallbackCmd = parseSlashCommand(firstCatalog.example);
        if (
          fallbackCmd &&
          !(fallbackCmd.kind === "load" && !fallbackCmd.name.trim())
        ) {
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
        <div className="flex w-full max-w-[420px] flex-col items-center gap-3 px-6 py-7 text-center">
          <Loader2
            className="h-5 w-5 animate-spin text-zinc-300"
            aria-hidden="true"
          />
          <p className="text-sm font-medium text-zinc-100">
            {t("Đang chuẩn bị bảng mô phỏng...", "Preparing simulation...")}
          </p>
          <p className="text-xs text-zinc-400">
            {t(
              "Tab sẽ tự cập nhật khi dữ liệu on-chain sẵn sàng.",
              "This tab updates automatically once on-chain data is ready."
            )}
          </p>
        </div>
      </div>
    );
  }

  const quickPrompts = [
    {
      id: "multi-pool-3k",
      label: t(
        "Chia $3,000 kiếm dòng tiền 30 ngày, lỗ tối đa $300",
        "Allocate $3,000 for 30d yield with $300 max loss"
      ),
      prompt: t(
        "Tôi có $3,000 muốn kiếm dòng tiền 30 ngày trên Solana nhưng không muốn lỗ quá $300 nếu thị trường sập — tự quét các pool uy tín đề xuất 3 phương án giúp tôi",
        "I have $3,000 for 30-day cashflow on Solana with a $300 max loss budget on a crash — scan trusted Crypto + RWA pools and propose 3 strategy options"
      ),
    },
    {
      id: "backtest-90d",
      label: t(
        "Backtest 90 ngày: LP SOL/USDC ±15% vs giữ SOL",
        "90d backtest: SOL/USDC ±15% LP vs holding SOL"
      ),
      prompt: t(
        "Backtest 90 ngày lịch sử thật CoinGecko cho chiến lược LP SOL/USDC ±15% vốn $5,000 so với giữ Spot HODL",
        "Run a 90-day CoinGecko historical backtest comparing $5,000 SOL/USDC ±15% CLMM LP vs Spot HODL"
      ),
    },
    {
      id: "wallet-surgery",
      label: walletAddress
        ? t(
            `Đánh giá & tái cân bằng ví ${shortenSolanaAddress(walletAddress)}`,
            `Review & rebalance ${shortenSolanaAddress(walletAddress)}`
          )
        : t(
            "Đánh giá & tái cân bằng ví toly.sol",
            "Review & rebalance toly.sol"
          ),
      prompt: walletAddress
        ? t(
            `Kiểm tra & tái cân bằng ví ${walletAddress}: kiểm tra Token-2022, trượt giá thoát lệnh Jupiter và mô phỏng tái cân bằng sang PAXG + USDC`,
            `Review and rebalance wallet ${walletAddress}: check Token-2022 flags, Jupiter exit slippage, and simulate rebalancing into PAXG + USDC`
          )
        : t(
            "Kiểm tra & tái cân bằng ví toly.sol: kiểm tra Token-2022, trượt giá thoát lệnh Jupiter và mô phỏng tái cân bằng sang PAXG + USDC",
            "Review and rebalance wallet toly.sol: check Token-2022 flags, Jupiter exit slippage, and simulate rebalancing into PAXG + USDC"
          ),
    },
  ];

  return (
    <div
      data-testid="new-tab-panel"
      className="daneon-scroll flex h-full w-full items-center justify-center overflow-y-auto bg-surface-1 px-5 py-6"
    >
      <div className="w-full max-w-[580px] space-y-6">
        {/* Minimalist Header */}
        <div className="flex items-center justify-between gap-2">
          <h1 className="text-sm font-semibold tracking-tight text-zinc-100">
            {t("Mở thị trường hoặc hỏi chiến lược", "Open market or ask a strategy")}
          </h1>
          {onOpenPortfolioTab && (
            <button
              type="button"
              data-testid="newtab-open-portfolio-btn"
              onClick={onOpenPortfolioTab}
              className="inline-flex items-center gap-1 text-xs font-medium text-zinc-400 transition-colors hover:text-zinc-100"
            >
              <span>{t("Danh mục", "Portfolio")} →</span>
            </button>
          )}
        </div>

        {/* Clean Command / Search Input */}
        <div className="space-y-2">
          <form onSubmit={handleSubmit}>
            <div className="flex items-center gap-2.5 rounded-[var(--radius-panel)] border border-border bg-surface-0 px-3.5 py-2.5 transition-colors focus-within:border-border-focus">
              {isSlashQuery ? (
                <Terminal
                  className="h-4 w-4 shrink-0 text-zinc-300"
                  aria-hidden="true"
                />
              ) : (
                <Search
                  className="h-4 w-4 shrink-0 text-zinc-500"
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
                  "Tìm token, gõ lệnh gạch chéo hoặc hỏi chiến lược",
                  "Search tokens, type slash commands or ask a strategy"
                )}
                placeholder={t(
                  "Tìm token (SOL, JUP, BONK...) hoặc hỏi chiến lược...",
                  "Search token (SOL, JUP, BONK...) or ask a strategy..."
                )}
                className="min-w-0 flex-1 bg-transparent text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
              />

              {remoteLoading && (
                <Loader2
                  className="h-3.5 w-3.5 shrink-0 animate-spin text-zinc-400"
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
                className="inline-flex h-6 shrink-0 items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-2 px-2 font-mono text-[11px] text-zinc-200 transition-colors hover:border-border-focus hover:bg-surface-3 hover:text-white disabled:opacity-40"
              >
                <CornerDownLeft className="h-3 w-3" aria-hidden="true" />
              </button>
            </div>
          </form>

          {/* Dynamic Slash Command Preview */}
          {isSlashQuery && (
            <div className="overflow-hidden rounded-[var(--radius-panel)] border border-border bg-surface-2 p-1.5">
              {parsedSlash && !(parsedSlash.kind === "load" && !parsedSlash.name.trim()) && (
                <button
                  type="button"
                  onClick={() => onRunSlashCommand(parsedSlash)}
                  className="mb-1 flex w-full items-center justify-between gap-2 rounded-[var(--radius-control)] border border-border-focus bg-surface-3 px-2.5 py-2 text-left text-xs text-zinc-100 transition-colors hover:bg-surface-3/80"
                >
                  <span className="inline-flex min-w-0 items-center gap-2">
                    <Terminal
                      className="h-3.5 w-3.5 shrink-0 text-zinc-300"
                      aria-hidden="true"
                    />
                    <span className="truncate font-mono font-semibold text-zinc-50">
                      {trimmed}
                    </span>
                  </span>
                  <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-zinc-300">
                    {t("Chạy", "Run")}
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
                        if (item.command === "/load" || item.command === "/save") {
                          setQuery(`${item.command} `);
                          inputRef.current?.focus();
                          return;
                        }
                        if (cmd) {
                          onRunSlashCommand(cmd);
                        } else {
                          setQuery(`${item.command} `);
                          inputRef.current?.focus();
                        }
                      }}
                      className="flex w-full items-center justify-between gap-3 rounded-[var(--radius-control)] px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-surface-3"
                    >
                      <span className="shrink-0 font-mono font-semibold text-zinc-100">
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

          {/* Dynamic Coin Search + Ask Action */}
          {!isSlashQuery && trimmed.length > 0 && (
            <div className="overflow-hidden rounded-[var(--radius-panel)] border border-border bg-surface-2 p-1.5">
              {matchedPools.length > 0 && (
                <div className="divide-y divide-border/70">
                  {matchedPools.map((pool) => {
                    const sus = isSuspiciousPool(pool);
                    return (
                      <button
                        key={pool.address}
                        type="button"
                        onClick={() => onSelectCoin(pool)}
                        className="flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left transition-colors hover:bg-surface-3"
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
                                {pool.baseSymbol}/{pool.quoteSymbol}
                              </span>
                              {sus && (
                                <span
                                  data-testid="new-tab-spoof-badge"
                                  className="shrink-0 font-mono text-[11px] font-semibold text-down"
                                >
                                  {t("Giả mạo", "Spoof")}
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
                              pool.priceChange24h == null ? "text-zinc-400" : pool.priceChange24h >= 0 ? "text-up" : "text-down"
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
                  <span className="truncate">
                    <span className="font-medium text-zinc-400">
                      {t("Hỏi Trợ lý:", "Ask Assistant:")}
                    </span>{" "}
                    {trimmed}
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
                    "Gõ tiếp để tìm token Solana hoặc nhập câu hỏi...",
                    "Keep typing to search Solana tokens or enter a question..."
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Top Solana Markets (Flat Terminal Grid + 6-card cold-start skeleton) */}
        {trimmed.length === 0 && (curatedTopCoins.length > 0 || pools.length === 0) && (
          <section className="space-y-2">
            <div className="flex items-center justify-between text-[11px] font-medium text-zinc-400">
              <span>{t("Thị trường Solana", "Solana Markets")}</span>
              <span className="font-mono text-zinc-500">
                {String(coingeckoModeLabel) === "Offline snapshot"
                  ? t("Dữ liệu dự phòng", "Offline snapshot")
                  : coingeckoModeLabel}
              </span>
            </div>
            {pools.length === 0 ? (
              <div
                data-testid="new-tab-top-coins-skeleton"
                aria-busy="true"
                aria-label={t("Đang tải thị trường Solana", "Loading Solana markets")}
                className="grid grid-cols-2 gap-1.5 sm:grid-cols-3"
              >
                {Array.from({ length: 6 }).map((_, idx) => (
                  <div
                    key={idx}
                    className="flex animate-pulse flex-col gap-2 rounded-[var(--radius-control)] border border-border bg-surface-0 px-2.5 py-2"
                  >
                    <div className="flex items-center gap-1.5">
                      <span className="h-4 w-4 shrink-0 rounded-full bg-surface-3" />
                      <span className="h-3 w-16 rounded bg-surface-3" />
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="h-3 w-14 rounded bg-surface-2" />
                      <span className="h-3 w-10 rounded bg-surface-2" />
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div
                data-testid="new-tab-top-coins"
                className="grid grid-cols-2 gap-1.5 sm:grid-cols-4"
              >
                {curatedTopCoins.map((pool) => (
                  <button
                    key={pool.address}
                    type="button"
                    onClick={() => onSelectCoin(pool)}
                    className="flex flex-col gap-1.5 rounded-[var(--radius-control)] border border-border bg-surface-0 px-2.5 py-2 text-left transition-colors hover:border-border-focus hover:bg-surface-2"
                  >
                    <div className="flex items-center gap-1.5">
                      {pool.baseImageUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={pool.baseImageUrl}
                          alt={pool.baseSymbol}
                          referrerPolicy="no-referrer"
                          className="h-4 w-4 shrink-0 rounded-full border border-border bg-surface-0 object-cover"
                        />
                      ) : (
                        <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-border bg-surface-1 font-mono text-[10px] font-semibold text-zinc-300">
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
                          pool.priceChange24h == null ? "text-zinc-400" : pool.priceChange24h >= 0 ? "text-up" : "text-down"
                        }`}
                      >
                        {formatSignedPct(pool.priceChange24h)}
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </section>
        )}

        {/* 3 Concise Plain Prompts (Flat 1px Hairline Rows — zero badge soup) */}
        {trimmed.length === 0 && (
          <section className="space-y-1.5">
            <div className="text-[11px] font-medium text-zinc-400">
              {t("Gợi ý phân tích", "Quick prompts")}
            </div>
            <div
              data-testid="new-tab-ai-starters"
              className="divide-y divide-border border-y border-border"
            >
              {quickPrompts.map((starter) => (
                <button
                  key={starter.id}
                  type="button"
                  data-testid={`newtab-starter-${starter.id}`}
                  disabled={aiRunning}
                  onClick={() => onRunPrompt(starter.prompt)}
                  className="group flex w-full items-center justify-between gap-3 py-2.5 text-left text-xs text-zinc-200 transition-colors hover:text-white disabled:opacity-50"
                >
                  <span className="truncate">{starter.label}</span>
                  <ArrowRight
                    className="h-3.5 w-3.5 shrink-0 text-zinc-500 transition-transform group-hover:translate-x-0.5 group-hover:text-zinc-200"
                    aria-hidden="true"
                  />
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
