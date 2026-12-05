"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  Loader2,
  RefreshCw,
  Search,
  Star,
  Terminal,
  X,
} from "lucide-react";
import type { PoolPreset, SolanaPool } from "@/lib/types";
import {
  SLASH_COMMAND_CATALOG,
  parseSlashCommand,
  type ParsedSlashCommand,
  type SavedWorkspace,
} from "@/lib/commands";
import { formatSignedPct, formatTokenPrice, formatUsdCompact } from "@/lib/format";
import { useLanguage } from "@/lib/i18n";

export type CoinPickerTabKey = "all" | "top-solana" | "rwa" | "meme" | "watchlist";
type SortKey = "symbol" | "priceUsd" | "priceChange24h" | "volume24hUsd" | "reserveUsd";
type SortDir = "asc" | "desc";

export interface CoinPickerDropdownProps {
  activePool: SolanaPool | null;
  watchlist: SolanaPool[];
  savedWorkspaces?: SavedWorkspace[];
  onToggleWatchlist: (pool: SolanaPool) => void;
  onRefreshWatchlistPrices?: (freshPools: SolanaPool[]) => void;
  onPoolsLoaded: (pools: SolanaPool[], source?: string) => void;
  onSelectPool: (pool: SolanaPool) => void;
  onRunSlashCommand?: (cmd: ParsedSlashCommand) => void;
}

interface CommandPaletteEntry {
  id: string;
  command: string;
  example: string;
  label: string;
  accent: "sky" | "emerald" | "violet" | "amber";
  prefillOnly?: boolean;
  executeRaw?: string;
}

const ACCENT_PILL_CLASSES: Record<CommandPaletteEntry["accent"], string> = {
  sky: "border-sky-400/25 bg-sky-400/12 text-sky-300",
  emerald: "border-emerald-400/25 bg-emerald-400/12 text-emerald-300",
  violet: "border-violet-400/25 bg-violet-400/12 text-violet-300",
  amber: "border-amber-400/25 bg-amber-400/12 text-amber-300",
};

interface PresetBucket {
  pools: SolanaPool[];
  loading: boolean;
}

function shortenDex(dexName: string): string {
  const clean = dexName.trim();
  if (/raydium/i.test(clean)) return "Raydium";
  if (/orca/i.test(clean)) return "Orca";
  if (/meteora/i.test(clean)) return "Meteora";
  if (/pumpswap|pump/i.test(clean)) return "Pump";
  if (/phoenix/i.test(clean)) return "Phoenix";
  if (/lifinity/i.test(clean)) return "Lifinity";
  return clean.split(" ")[0] || "DEX";
}

function TokenAvatar({
  symbol,
  imageUrl,
  size = 18,
}: {
  symbol: string;
  imageUrl?: string | null;
  size?: 18 | 22;
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showImage = Boolean(imageUrl && failedSrc !== imageUrl);
  const dimClass = size === 22 ? "h-[22px] w-[22px]" : "h-[18px] w-[18px]";
  const textClass = size === 22 ? "text-[9px]" : "text-[8px]";

  return (
    <span
      className={`flex ${dimClass} shrink-0 items-center justify-center overflow-hidden rounded-full border border-white/[0.1] bg-[#171b26]`}
    >
      {showImage && imageUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={imageUrl}
          alt={symbol}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailedSrc(imageUrl)}
          className="h-full w-full object-cover"
        />
      ) : (
        <span className={`font-mono font-semibold text-sky-300 ${textClass}`}>
          {symbol.slice(0, 2).toUpperCase()}
        </span>
      )}
    </span>
  );
}

export function CoinPickerDropdown({
  activePool,
  watchlist,
  savedWorkspaces = [],
  onToggleWatchlist,
  onRefreshWatchlistPrices,
  onPoolsLoaded,
  onSelectPool,
  onRunSlashCommand,
}: CoinPickerDropdownProps) {
  const { locale, t } = useLanguage();
  const [open, setOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<CoinPickerTabKey>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SolanaPool[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [sortKey, setSortKey] = useState<SortKey | null>(null);
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const [refreshingAll, setRefreshingAll] = useState(false);

  const [buckets, setBuckets] = useState<Record<PoolPreset, PresetBucket>>({
    "top-solana": { pools: [], loading: true },
    rwa: { pools: [], loading: true },
    meme: { pools: [], loading: true },
  });

  // Scoped highlight index so switching tabs/search/reopening starts cleanly at 0 without effect setState
  const [highlightState, setHighlightState] = useState<{
    scope: string;
    index: number;
  }>({ scope: "", index: 0 });

  const containerRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const searchAbortRef = useRef<AbortController | null>(null);
  const rowRefs = useRef<Array<HTMLTableRowElement | null>>([]);
  const onPoolsLoadedRef = useRef(onPoolsLoaded);
  const onRefreshWatchlistRef = useRef(onRefreshWatchlistPrices);

  useEffect(() => {
    onPoolsLoadedRef.current = onPoolsLoaded;
  }, [onPoolsLoaded]);

  useEffect(() => {
    onRefreshWatchlistRef.current = onRefreshWatchlistPrices;
  }, [onRefreshWatchlistPrices]);

  const watchlistAddresses = useMemo(
    () => new Set(watchlist.map((p) => p.address)),
    [watchlist]
  );

  // Background loader for all 3 Solana presets on mount (bootstraps SOL/USDC deterministically)
  const loadPreset = useCallback(async (preset: PoolPreset) => {
    try {
      const res = await fetch(`/api/pools?preset=${encodeURIComponent(preset)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { pools?: SolanaPool[]; source?: string };
      const fetched = Array.isArray(data.pools) ? data.pools : [];
      setBuckets((prev) => ({
        ...prev,
        [preset]: { pools: fetched, loading: false },
      }));
      if (fetched.length > 0) {
        onPoolsLoadedRef.current(
          fetched,
          typeof data.source === "string" ? data.source : undefined
        );
        onRefreshWatchlistRef.current?.(fetched);
      }
    } catch {
      setBuckets((prev) => ({
        ...prev,
        [preset]: { ...prev[preset], loading: false },
      }));
    }
  }, []);

  const handleRefreshAll = useCallback(async () => {
    setRefreshingAll(true);
    await Promise.allSettled([
      loadPreset("top-solana"),
      loadPreset("rwa"),
      loadPreset("meme"),
    ]);
    setRefreshingAll(false);
  }, [loadPreset]);

  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled) return;
      void Promise.allSettled([
        loadPreset("top-solana"),
        loadPreset("rwa"),
        loadPreset("meme"),
      ]);
    });
    return () => {
      cancelled = true;
    };
  }, [loadPreset]);

  // Debounced live server search when user types a coin query (skip in "/" slash command mode)
  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed || trimmed.startsWith("/")) {
      searchAbortRef.current?.abort();
      return;
    }

    const timer = setTimeout(async () => {
      searchAbortRef.current?.abort();
      const controller = new AbortController();
      searchAbortRef.current = controller;
      setSearchLoading(true);
      try {
        const res = await fetch(
          `/api/pools?q=${encodeURIComponent(trimmed)}&preset=top-solana`,
          { signal: controller.signal }
        );
        if (!res.ok) throw new Error("Search failed");
        const data = (await res.json()) as { pools?: SolanaPool[]; source?: string };
        const found = Array.isArray(data.pools) ? data.pools : [];
        setSearchResults(found);
        if (found.length > 0) {
          onPoolsLoadedRef.current(
            found,
            typeof data.source === "string" ? data.source : undefined
          );
        }
      } catch (err) {
        if ((err as Error)?.name !== "AbortError") {
          setSearchResults([]);
        }
      } finally {
        if (!controller.signal.aborted) {
          setSearchLoading(false);
        }
      }
    }, 280);

    return () => clearTimeout(timer);
  }, [searchQuery]);

  // Global Cmd+K / Ctrl+K shortcut, "/" Raycast command trigger, & Escape close
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((prev) => {
          const next = !prev;
          if (next) {
            setSearchQuery((q) => (q.trim().startsWith("/") ? "" : q));
          }
          return next;
        });
        return;
      }
      if (e.key === "Escape") {
        setOpen(false);
        setSearchQuery((q) => (q.trim().startsWith("/") ? "" : q));
        return;
      }
      if (e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const active = document.activeElement as HTMLElement | null;
        const tag = active?.tagName?.toLowerCase();
        const isEditable =
          tag === "input" ||
          tag === "textarea" ||
          tag === "select" ||
          Boolean(active?.isContentEditable);
        if (!isEditable) {
          e.preventDefault();
          setSearchQuery("/");
          setOpen(true);
        }
      }
    };
    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, []);

  // Outside click closes dropdown & auto-focuses search input on open
  useEffect(() => {
    if (!open) return;

    const raf = requestAnimationFrame(() => {
      const el = searchInputRef.current;
      if (el) {
        el.focus();
        const end = el.value.length;
        el.setSelectionRange(end, end);
      }
    });

    const handlePointerDown = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as globalThis.Node)
      ) {
        setOpen(false);
        setSearchQuery((q) => (q.trim().startsWith("/") ? "" : q));
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("mousedown", handlePointerDown);
    };
  }, [open]);

  // Deduplicated merged list for "all" tab (Top Solana first, then RWA, then Meme)
  const allDedupedPools = useMemo(() => {
    const seen = new Set<string>();
    const out: SolanaPool[] = [];
    for (const list of [
      buckets["top-solana"].pools,
      buckets.rwa.pools,
      buckets.meme.pools,
      watchlist,
    ]) {
      for (const p of list) {
        if (!seen.has(p.address)) {
          seen.add(p.address);
          out.push(p);
        }
      }
    }
    return out;
  }, [buckets, watchlist]);

  const displayedPools = useMemo(() => {
    const trimmed = searchQuery.trim().toLowerCase();
    let baseList: SolanaPool[];

    if (trimmed.length > 0) {
      // Combine instant local matches + live server search results, deduplicated by address
      const seen = new Set<string>();
      const merged: SolanaPool[] = [];
      const localSource =
        activeTab === "watchlist"
          ? watchlist
          : activeTab === "all"
            ? allDedupedPools
            : buckets[activeTab].pools;

      for (const p of localSource) {
        const hay = `${p.baseSymbol} ${p.quoteSymbol} ${p.name} ${p.dexName} ${p.address}`.toLowerCase();
        if (hay.includes(trimmed) && !seen.has(p.address)) {
          seen.add(p.address);
          merged.push(p);
        }
      }
      if (activeTab !== "watchlist") {
        for (const p of searchResults) {
          if (!seen.has(p.address)) {
            seen.add(p.address);
            merged.push(p);
          }
        }
      }
      baseList = merged;
    } else if (activeTab === "all") {
      baseList = allDedupedPools;
    } else if (activeTab === "watchlist") {
      baseList = watchlist;
    } else {
      baseList = buckets[activeTab].pools;
    }

    if (!sortKey) return baseList;

    const sorted = [...baseList];
    const dir = sortDir === "asc" ? 1 : -1;
    sorted.sort((a, b) => {
      if (sortKey === "symbol") {
        return a.baseSymbol.localeCompare(b.baseSymbol) * dir;
      }
      return ((a[sortKey] ?? 0) - (b[sortKey] ?? 0)) * dir;
    });
    return sorted;
  }, [
    searchQuery,
    activeTab,
    watchlist,
    allDedupedPools,
    buckets,
    searchResults,
    sortKey,
    sortDir,
  ]);

  const isCommandMode = searchQuery.trim().startsWith("/");

  const commandEntries = useMemo<CommandPaletteEntry[]>(() => {
    if (!isCommandMode) return [];
    const q = searchQuery.trim().toLowerCase();
    const out: CommandPaletteEntry[] = [];

    for (const item of SLASH_COMMAND_CATALOG) {
      const label = locale === "vi" ? item.labelVi : item.labelEn;
      const hay = `${item.command} ${item.example} ${label}`.toLowerCase();
      if (q === "/" || hay.includes(q) || q.startsWith(item.command.toLowerCase())) {
        out.push({
          id: `cmd:${item.command}`,
          command: item.command,
          example: item.example,
          label,
          accent: item.accent,
          prefillOnly: item.command === "/save",
          executeRaw:
            item.command === "/compare"
              ? item.example
              : item.command === "/whale"
                ? "/whale"
                : item.command,
        });
      }
    }

    if ((q === "/" || q.startsWith("/load") || q.startsWith("/open")) && savedWorkspaces.length > 0) {
      const loadArg = q.replace(/^\/(?:load|open)\s*/, "").trim();
      for (const ws of savedWorkspaces) {
        if (!loadArg || ws.name.toLowerCase().includes(loadArg)) {
          out.push({
            id: `ws:${ws.id}`,
            command: `/load ${ws.name}`,
            example: `${ws.nodeCount} ${locale === "vi" ? "nút" : "nodes"}`,
            label: t(`Mở lại workspace "${ws.name}"`, `Load saved workspace "${ws.name}"`),
            accent: "violet",
            executeRaw: `/load ${ws.name}`,
          });
        }
      }
    }

    return out;
  }, [isCommandMode, searchQuery, locale, savedWorkspaces, t]);

  const activeListLength = isCommandMode ? commandEntries.length : displayedPools.length;
  const highlightScope = `${open ? "1" : "0"}:${isCommandMode ? "cmd" : activeTab}:${searchQuery.trim().toLowerCase()}:${sortKey ?? ""}:${sortDir}`;
  const rawHighlight =
    highlightState.scope === highlightScope ? highlightState.index : 0;
  const highlightedIndex =
    activeListLength === 0
      ? -1
      : Math.min(Math.max(0, rawHighlight), activeListLength - 1);

  const handleSortClick = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((prev) => (prev === "desc" ? "asc" : "desc"));
    } else {
      setSortKey(key);
      setSortDir(key === "symbol" ? "asc" : "desc");
    }
  };

  const handleSelectAndClose = (pool: SolanaPool) => {
    onSelectPool(pool);
    setOpen(false);
  };

  const executeCommandEntry = (entry: CommandPaletteEntry) => {
    if (entry.prefillOnly) {
      const nextText = `${entry.command} `;
      setSearchQuery(nextText);
      requestAnimationFrame(() => {
        const el = searchInputRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(nextText.length, nextText.length);
        }
      });
      return;
    }
    const parsed = parseSlashCommand(entry.executeRaw ?? entry.example);
    if (parsed && onRunSlashCommand) {
      onRunSlashCommand(parsed);
      setSearchQuery("");
      setOpen(false);
    }
  };

  const handleDropdownKeyDown = (e: React.KeyboardEvent) => {
    if (isCommandMode) {
      if (e.key === "ArrowDown" && commandEntries.length > 0) {
        e.preventDefault();
        const next = (highlightedIndex + 1) % commandEntries.length;
        setHighlightState({ scope: highlightScope, index: next });
        return;
      }
      if (e.key === "ArrowUp" && commandEntries.length > 0) {
        e.preventDefault();
        const next =
          (highlightedIndex - 1 + commandEntries.length) % commandEntries.length;
        setHighlightState({ scope: highlightScope, index: next });
        return;
      }
      if (e.key === "Tab" && commandEntries.length > 0) {
        const entry = commandEntries[highlightedIndex] ?? commandEntries[0];
        if (entry) {
          e.preventDefault();
          const completed = `${entry.command} `;
          setSearchQuery(completed);
        }
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        const exact = parseSlashCommand(searchQuery);
        if (
          exact &&
          onRunSlashCommand &&
          !(exact.kind === "load" && !exact.name)
        ) {
          onRunSlashCommand(exact);
          setSearchQuery("");
          setOpen(false);
          return;
        }
        const entry = commandEntries[highlightedIndex] ?? commandEntries[0];
        if (entry) {
          executeCommandEntry(entry);
        }
      }
      return;
    }

    if (displayedPools.length === 0) return;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      const next = (highlightedIndex + 1) % displayedPools.length;
      setHighlightState({ scope: highlightScope, index: next });
      rowRefs.current[next]?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      const next =
        (highlightedIndex - 1 + displayedPools.length) % displayedPools.length;
      setHighlightState({ scope: highlightScope, index: next });
      rowRefs.current[next]?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter") {
      const picked = displayedPools[highlightedIndex] ?? displayedPools[0];
      if (picked) {
        e.preventDefault();
        handleSelectAndClose(picked);
      }
    }
  };

  const tabs: Array<{ key: CoinPickerTabKey; label: string; count?: number }> = [
    { key: "all", label: t("Tất cả", "All") },
    { key: "top-solana", label: t("Top Pool", "Top Pools") },
    { key: "rwa", label: t("RWA & Vàng", "RWA") },
    { key: "meme", label: t("Xu hướng", "Trending") },
    {
      key: "watchlist",
      label: t("Theo dõi", "Watchlist"),
      count: watchlist.length > 0 ? watchlist.length : undefined,
    },
  ];

  const isBucketLoading =
    activeTab === "all"
      ? buckets["top-solana"].loading && displayedPools.length === 0
      : activeTab !== "watchlist" &&
        buckets[activeTab].loading &&
        displayedPools.length === 0;

  const renderSortIcon = (key: SortKey) => {
    if (sortKey !== key) return null;
    return sortDir === "asc" ? (
      <ChevronUp className="inline h-3 w-3 text-sky-400" />
    ) : (
      <ChevronDown className="inline h-3 w-3 text-sky-400" />
    );
  };

  return (
    <div ref={containerRef} className="relative">
      {/* Hyperliquid-style Top-Bar Coin Picker Trigger Pill */}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={t("Chọn đồng coin (⌘K)", "Switch or open coin (⌘K)")}
        className={`inline-flex h-7 items-center gap-1.5 rounded-lg border px-2 transition ${
          open
            ? "border-sky-400/40 bg-[#181c28] text-white"
            : "border-white/[0.08] bg-[#141720] text-zinc-100 hover:border-white/[0.14] hover:bg-white/[0.06]"
        }`}
      >
        <TokenAvatar
          symbol={activePool?.baseSymbol ?? "SOL"}
          imageUrl={activePool?.baseImageUrl}
          size={18}
        />
        <span className="whitespace-nowrap text-xs font-semibold tracking-tight text-zinc-100">
          {activePool
            ? `${activePool.baseSymbol}/${activePool.quoteSymbol}`
            : "SOL/USDC"}
        </span>
        {activePool && (
          <span className="hidden font-mono text-[11px] tabular-nums text-zinc-400 sm:inline">
            {formatTokenPrice(activePool.priceUsd)}
          </span>
        )}
        <kbd className="hidden rounded border border-white/[0.08] bg-white/[0.03] px-1 py-0 font-mono text-[9.5px] leading-4 text-zinc-500 md:inline">
          ⌘K
        </kbd>
        <ChevronDown
          className={`h-3.5 w-3.5 text-zinc-400 transition-transform ${
            open ? "rotate-180 text-sky-300" : ""
          }`}
        />
      </button>

      {/* Floating Hyperliquid-Style Pro Market Table Dropdown */}
      {open && (
        <div
          onKeyDown={handleDropdownKeyDown}
          role="dialog"
          aria-label={t("Chọn thị trường Solana", "Solana Market Picker")}
          className="absolute left-0 top-[calc(100%+6px)] z-50 w-[760px] max-w-[calc(100vw-24px)] overflow-hidden rounded-xl border border-white/[0.1] bg-[#0e1016]/98 shadow-2xl backdrop-blur-xl"
        >
          {/* 1. Search / Slash Command Input Bar */}
          <div className="p-2.5 pb-2">
            <div className="relative flex items-center">
              {isCommandMode ? (
                <Terminal className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-sky-400" />
              ) : (
                <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-zinc-500" />
              )}
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => {
                  const val = e.target.value;
                  setSearchQuery(val);
                  if (!val.trim() || val.trim().startsWith("/")) {
                    setSearchResults([]);
                    setSearchLoading(false);
                  }
                }}
                placeholder={t(
                  "Tìm kiếm coin hoặc gõ /lệnh...",
                  "Search coins or type /command..."
                )}
                aria-label={t("Tìm kiếm coin hoặc nhập lệnh", "Search coins or run slash command")}
                className="w-full rounded-lg border border-white/[0.08] bg-[#141720] py-1.5 pl-8 pr-8 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-sky-400/45 focus:outline-none"
              />
              {searchLoading ? (
                <Loader2 className="absolute right-2.5 h-3.5 w-3.5 animate-spin text-sky-400" />
              ) : searchQuery ? (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery("");
                    setSearchResults([]);
                    searchInputRef.current?.focus();
                  }}
                  aria-label={t("Xóa tìm kiếm", "Clear search")}
                  className="absolute right-2 rounded p-0.5 text-zinc-500 transition hover:text-zinc-200"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </div>
          </div>

          {isCommandMode ? (
            /* Raycast "/" Slash-Command Palette Mode */
            <div className="daneon-scroll max-h-[420px] space-y-1 overflow-y-auto px-2 pb-2 pt-0.5">
              {commandEntries.length === 0 ? (
                <div className="px-3 py-8 text-center text-xs text-zinc-500">
                  {t(
                    "Nhấn Enter để thực thi lệnh hoặc gõ /compare, /ai-meme, /whale, /save, /load, /reset.",
                    "Press Enter to run or try /compare, /ai-meme, /whale, /save, /load, /reset."
                  )}
                </div>
              ) : (
                commandEntries.map((entry, idx) => {
                  const isHighlighted = idx === highlightedIndex;
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      onClick={() => executeCommandEntry(entry)}
                      onMouseEnter={() =>
                        setHighlightState({ scope: highlightScope, index: idx })
                      }
                      className={`flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left transition ${
                        isHighlighted
                          ? "bg-white/[0.07] text-white"
                          : "text-zinc-300 hover:bg-white/[0.04]"
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span
                          className={`shrink-0 rounded-md border px-2 py-0.5 font-mono text-[11px] font-semibold ${ACCENT_PILL_CLASSES[entry.accent]}`}
                        >
                          {entry.command}
                        </span>
                        <span className="truncate text-xs text-zinc-300">
                          {entry.label}
                        </span>
                      </div>
                      <span className="hidden shrink-0 font-mono text-[10px] text-zinc-500 sm:inline">
                        {entry.example}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          ) : (
            <>
              {/* 2. Underlined Category Tabs */}
          <div className="flex items-center justify-between border-b border-white/[0.07] px-3">
            <div className="flex items-center gap-1" role="tablist">
              {tabs.map((tab) => {
                const selected = activeTab === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    onClick={() => setActiveTab(tab.key)}
                    className={`inline-flex items-center gap-1 border-b-2 px-2.5 py-2 text-[11px] font-medium transition ${
                      selected
                        ? "border-sky-400 text-zinc-100"
                        : "border-transparent text-zinc-500 hover:text-zinc-300"
                    }`}
                  >
                    <span>{tab.label}</span>
                    {tab.count !== undefined && (
                      <span className="rounded bg-white/[0.07] px-1 font-mono text-[9.5px] tabular-nums text-zinc-300">
                        {tab.count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => void handleRefreshAll()}
              disabled={refreshingAll}
              title={t("Tải lại", "Refresh")}
              aria-label={t("Tải lại thị trường", "Refresh markets")}
              className="flex h-6 w-6 items-center justify-center rounded text-zinc-500 transition hover:bg-white/[0.06] hover:text-zinc-200 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3 w-3 ${refreshingAll ? "animate-spin text-sky-400" : ""}`}
              />
            </button>
          </div>

          {/* 3. Sortable 5-Column Pro Market Table */}
          <div className="daneon-scroll max-h-[420px] overflow-y-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="sticky top-0 z-10 bg-[#0e1016] text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                <tr className="border-b border-white/[0.06]">
                  <th className="w-8 px-2.5 py-2" aria-label={t("Theo dõi", "Star")} />
                  <th className="px-2 py-2">
                    <button
                      type="button"
                      onClick={() => handleSortClick("symbol")}
                      className="inline-flex items-center gap-0.5 uppercase tracking-wider transition hover:text-zinc-200"
                    >
                      {t("Mã", "Symbol")} {renderSortIcon("symbol")}
                    </button>
                  </th>
                  <th className="px-2.5 py-2 text-right">
                    <button
                      type="button"
                      onClick={() => handleSortClick("priceUsd")}
                      className="inline-flex items-center gap-0.5 uppercase tracking-wider transition hover:text-zinc-200"
                    >
                      {t("Giá", "Price")} {renderSortIcon("priceUsd")}
                    </button>
                  </th>
                  <th className="px-2.5 py-2 text-right">
                    <button
                      type="button"
                      onClick={() => handleSortClick("priceChange24h")}
                      className="inline-flex items-center gap-0.5 uppercase tracking-wider transition hover:text-zinc-200"
                    >
                      {t("Thay đổi 24h", "24h Change")} {renderSortIcon("priceChange24h")}
                    </button>
                  </th>
                  <th className="px-2.5 py-2 text-right">
                    <button
                      type="button"
                      onClick={() => handleSortClick("volume24hUsd")}
                      className="inline-flex items-center gap-0.5 uppercase tracking-wider transition hover:text-zinc-200"
                    >
                      {t("KL 24h", "24h Vol")} {renderSortIcon("volume24hUsd")}
                    </button>
                  </th>
                  <th className="px-3 py-2 text-right">
                    <button
                      type="button"
                      onClick={() => handleSortClick("reserveUsd")}
                      className="inline-flex items-center gap-0.5 uppercase tracking-wider transition hover:text-zinc-200"
                    >
                      {t("Thanh khoản", "Liquidity")} {renderSortIcon("reserveUsd")}
                    </button>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.04]">
                {isBucketLoading ? (
                  Array.from({ length: 6 }).map((_, idx) => (
                    <tr key={idx}>
                      <td colSpan={6} className="px-3 py-2">
                        <div className="h-7 animate-pulse rounded-md bg-white/[0.03]" />
                      </td>
                    </tr>
                  ))
                ) : displayedPools.length === 0 ? (
                  <tr>
                    <td
                      colSpan={6}
                      className="px-4 py-10 text-center text-xs text-zinc-500"
                    >
                      {activeTab === "watchlist"
                        ? t("Chưa có cặp theo dõi.", "No starred pools yet.")
                        : t("Không tìm thấy thị trường phù hợp.", "No matching markets.")}
                    </td>
                  </tr>
                ) : (
                  displayedPools.map((pool, idx) => {
                    const isStarred = watchlistAddresses.has(pool.address);
                    const isActive = activePool?.address === pool.address;
                    const isHighlighted = idx === highlightedIndex;
                    return (
                      <tr
                        key={pool.address}
                        ref={(el) => {
                          rowRefs.current[idx] = el;
                        }}
                        onClick={() => handleSelectAndClose(pool)}
                        onMouseEnter={() =>
                          setHighlightState({ scope: highlightScope, index: idx })
                        }
                        className={`cursor-pointer border-l-2 transition-colors ${
                          isActive
                            ? "border-l-sky-400 bg-sky-400/[0.06]"
                            : isHighlighted
                              ? "border-l-transparent bg-white/[0.05]"
                              : "border-l-transparent hover:bg-white/[0.04]"
                        }`}
                      >
                        <td className="px-2.5 py-2 text-center">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onToggleWatchlist(pool);
                            }}
                            aria-label={
                              isStarred
                                ? t("Bỏ theo dõi", "Unstar")
                                : t("Theo dõi", "Star")
                            }
                            className={`inline-flex items-center justify-center rounded p-0.5 transition ${
                              isStarred
                                ? "text-amber-400 hover:text-amber-300"
                                : "text-zinc-600 hover:text-zinc-300"
                            }`}
                          >
                            <Star
                              className={`h-3.5 w-3.5 ${isStarred ? "fill-amber-400" : ""}`}
                            />
                          </button>
                        </td>
                        <td className="whitespace-nowrap px-2 py-2">
                          <div className="flex items-center gap-2">
                            <TokenAvatar
                              symbol={pool.baseSymbol}
                              imageUrl={pool.baseImageUrl}
                              size={22}
                            />
                            <div className="flex items-center gap-1.5">
                              <span className="font-semibold text-zinc-100">
                                {pool.baseSymbol}
                                <span className="font-normal text-zinc-500">
                                  /{pool.quoteSymbol}
                                </span>
                              </span>
                              <span className="rounded bg-sky-400/12 px-1.5 py-0.5 font-mono text-[9.5px] font-medium leading-none text-sky-300/90">
                                {shortenDex(pool.dexName)}
                              </span>
                            </div>
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-2.5 py-2 text-right font-mono tabular-nums text-zinc-100">
                          {formatTokenPrice(pool.priceUsd)}
                        </td>
                        <td
                          className={`whitespace-nowrap px-2.5 py-2 text-right font-mono tabular-nums ${
                            pool.priceChange24h >= 0
                              ? "text-emerald-400"
                              : "text-rose-400"
                          }`}
                        >
                          {formatSignedPct(pool.priceChange24h)}
                        </td>
                        <td className="whitespace-nowrap px-2.5 py-2 text-right font-mono tabular-nums text-zinc-300">
                          {formatUsdCompact(pool.volume24hUsd)}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums text-zinc-300">
                          {formatUsdCompact(pool.reserveUsd)}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
            </>
          )}

          {/* 4. Crisp Keyboard Shortcut Footer Bar */}
          <div className="flex flex-wrap items-center gap-3.5 border-t border-white/[0.07] bg-[#0b0d12] px-3 py-1.5 text-[10px] text-zinc-500">
            <span className="inline-flex items-center gap-1">
              <kbd className="rounded border border-white/[0.1] bg-white/[0.04] px-1 py-0.5 font-mono text-[9.5px] leading-none text-zinc-300">
                ⌘K
              </kbd>
              <span>Coin</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="rounded border border-white/[0.1] bg-white/[0.04] px-1 py-0.5 font-mono text-[9.5px] leading-none text-zinc-300">
                /
              </kbd>
              <span>{t("Lệnh", "Cmd")}</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="rounded border border-white/[0.1] bg-white/[0.04] px-1 py-0.5 font-mono text-[9.5px] leading-none text-zinc-300">
                ↑↓
              </kbd>
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="rounded border border-white/[0.1] bg-white/[0.04] px-1 py-0.5 font-mono text-[9.5px] leading-none text-zinc-300">
                Enter
              </kbd>
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="rounded border border-white/[0.1] bg-white/[0.04] px-1 py-0.5 font-mono text-[9.5px] leading-none text-zinc-300">
                Esc
              </kbd>
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
