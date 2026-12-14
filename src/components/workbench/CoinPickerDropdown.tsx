"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Command } from "cmdk";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronDown,
  ChevronUp,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Star,
  Terminal,
  X,
} from "lucide-react";
import { toast } from "sonner";
import type { SolanaPool } from "@/lib/types";
import { poolPresetOptions, poolSearchOptions, selectPools } from "./pool-presets";
import {
  SLASH_COMMAND_CATALOG,
  parseSlashCommand,
  type ParsedSlashCommand,
} from "@/lib/commands";
import type { SavedWorkspaceRecord } from "@/store/workbenchStore";
import { formatSignedPct, formatTokenPrice, formatUsdCompact } from "@/lib/format";
import { useLiveMintTick } from "@/lib/live-tick-hub";
import { useLanguage } from "@/lib/i18n";
import { PanelState } from "@/components/ui/PanelState";

export type CoinPickerTabKey = "all" | "top-solana" | "rwa" | "meme" | "watchlist";
type SortKey = "symbol" | "priceUsd" | "priceChange24h" | "volume24hUsd" | "reserveUsd";
type SortDir = "asc" | "desc";

export interface CoinPickerDropdownProps {
  activePool: SolanaPool | null;
  watchlistAddresses: string[];
  savedWorkspaces?: SavedWorkspaceRecord[];
  externalOpenRequest?: { seq: number; mode: "switch" | "add-tab" } | null;
  onToggleWatchlist: (pool: SolanaPool) => void;
  onPoolsLoaded?: (pools: SolanaPool[]) => void;
  onSelectPool: (pool: SolanaPool) => void;
  onAddPoolTab?: (pool: SolanaPool) => void;
  onRunSlashCommand?: (cmd: ParsedSlashCommand) => void;
}

interface CommandPaletteEntry {
  id: string;
  command: string;
  example: string;
  label: string;
  prefillOnly?: boolean;
  executeRaw?: string;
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

  return (
    <span
      className={`flex ${dimClass} shrink-0 items-center justify-center overflow-hidden rounded-full border border-border bg-surface-3`}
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
        <span className="font-mono text-[11px] font-semibold text-accent">
          {symbol.slice(0, 2).toUpperCase()}
        </span>
      )}
    </span>
  );
}

export function CoinPickerDropdown({
  activePool,
  watchlistAddresses,
  savedWorkspaces = [],
  externalOpenRequest,
  onToggleWatchlist,
  onPoolsLoaded,
  onSelectPool,
  onAddPoolTab,
  onRunSlashCommand,
}: CoinPickerDropdownProps) {
  const { locale, t } = useLanguage();
  const queryClient = useQueryClient();

  const [open, setOpen] = useState(false);
  const [pickerMode, setPickerMode] = useState<"switch" | "add-tab">("switch");
  const [activeTab, setActiveTab] = useState<CoinPickerTabKey>("top-solana");
  const [searchQuery, setSearchQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [sortKey, setSortKey] = useState<SortKey | null>(null);
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const [refreshingAll, setRefreshingAll] = useState(false);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const onPoolsLoadedRef = useRef(onPoolsLoaded);
  const lastExternalOpenSeqRef = useRef(0);
  const lastExternalOpenAtRef = useRef(0);

  useEffect(() => {
    onPoolsLoadedRef.current = onPoolsLoaded;
  }, [onPoolsLoaded]);

  const watchlistSet = useMemo(
    () => new Set(watchlistAddresses),
    [watchlistAddresses]
  );

  // Shared React Query pool buckets (deduplicated with DaNeonWorkbench)
  const topQuery = useQuery({
    ...poolPresetOptions("top-solana"),
    select: selectPools,
  });
  const rwaQuery = useQuery({
    ...poolPresetOptions("rwa"),
    enabled: open && (activeTab === "all" || activeTab === "rwa" || activeTab === "watchlist"),
    select: selectPools,
  });
  const memeQuery = useQuery({
    ...poolPresetOptions("meme"),
    enabled: open && (activeTab === "all" || activeTab === "meme" || activeTab === "watchlist"),
    select: selectPools,
  });

  // Debounce server search when not in "/" command mode
  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed || trimmed.startsWith("/")) {
      const timer = setTimeout(() => setDebouncedQuery(""), 0);
      return () => clearTimeout(timer);
    }
    const timer = setTimeout(() => setDebouncedQuery(trimmed), 260);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const searchRemoteQuery = useQuery({
    ...poolSearchOptions(debouncedQuery),
    enabled: open && debouncedQuery.length >= 2,
  });

  // Notify parent registry ONLY when live remote search yields genuine non-fallback pools
  useEffect(() => {
    if (
      searchRemoteQuery.data &&
      searchRemoteQuery.data.source !== "fallback" &&
      searchRemoteQuery.data.pools.length > 0
    ) {
      onPoolsLoadedRef.current?.(searchRemoteQuery.data.pools);
    }
  }, [searchRemoteQuery.data]);

  const handleRefreshAll = useCallback(async () => {
    setRefreshingAll(true);
    try {
      const queryKey = debouncedQuery.length >= 2
        ? ["solana-pools-search", debouncedQuery] : ["solana-pools"];
      await queryClient.invalidateQueries({ queryKey });
    } catch {
      toast.error(t("Không thể làm mới danh sách pool.", "Failed to refresh pools."));
    } finally {
      setRefreshingAll(false);
    }
  }, [debouncedQuery, queryClient, t]);

  const closePopover = useCallback(() => {
    setOpen(false);
    setPickerMode("switch");
    setSearchQuery("");
    setDebouncedQuery("");
  }, []);

  // External open request (e.g. Dockview "+" -> "Mở cặp Coin mới" opens in Add-Tab mode)
  useEffect(() => {
    if (!externalOpenRequest) return;
    if (externalOpenRequest.seq === lastExternalOpenSeqRef.current) return;
    lastExternalOpenSeqRef.current = externalOpenRequest.seq;

    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled) return;
      lastExternalOpenAtRef.current = performance.now();
      setPickerMode(externalOpenRequest.mode);
      setSearchQuery("");
      setOpen(true);
    });
    return () => {
      cancelled = true;
    };
  }, [externalOpenRequest]);

  // Global Cmd+K / Ctrl+K shortcut & "/" Raycast slash trigger
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((prev) => {
          const next = !prev;
          if (next) {
            setPickerMode("switch");
            setSearchQuery((q) => (q.trim().startsWith("/") ? "" : q));
          }
          return next;
        });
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
          setPickerMode("switch");
          setSearchQuery("/");
          setOpen(true);
        }
      }
    };
    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, []);

  // Capture-phase outside pointerdown guard (guarantees dismissal over React Flow d3-zoom & Dockview)
  useEffect(() => {
    if (!open) return;

    const raf = requestAnimationFrame(() => {
      const el = inputRef.current;
      if (el) {
        el.focus();
        const end = el.value.length;
        el.setSelectionRange(end, end);
      }
    });

    const handleCaptureOutside = (e: Event) => {
      if (performance.now() - lastExternalOpenAtRef.current < 180) return;
      const target = e.target;
      if (!(target instanceof Node)) return;
      if (triggerRef.current?.contains(target)) return;
      if (contentRef.current?.contains(target)) return;
      if (
        target instanceof Element &&
        target.closest("[data-dock-add-tab-menu]")
      ) {
        return;
      }
      closePopover();
    };

    document.addEventListener("pointerdown", handleCaptureOutside, true);
    document.addEventListener("mousedown", handleCaptureOutside, true);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("pointerdown", handleCaptureOutside, true);
      document.removeEventListener("mousedown", handleCaptureOutside, true);
    };
  }, [open, closePopover]);

  const allDedupedPools = useMemo(() => {
    const seen = new Set<string>();
    const out: SolanaPool[] = [];
    for (const list of [
      topQuery.data ?? [],
      rwaQuery.data ?? [],
      memeQuery.data ?? [],
    ]) {
      for (const p of list) {
        if (!seen.has(p.address)) {
          seen.add(p.address);
          out.push(p);
        }
      }
    }
    return out;
  }, [topQuery.data, rwaQuery.data, memeQuery.data]);

  const watchlistedPools = useMemo(
    () => allDedupedPools.filter((p) => watchlistSet.has(p.address)),
    [allDedupedPools, watchlistSet]
  );

  const isCommandMode = searchQuery.trim().startsWith("/");

  const displayedPools = useMemo(() => {
    const raw = searchQuery.trim();
    const trimmed = raw.toLowerCase();
    const addressQuery = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(raw);
    const exact = (pool: SolanaPool) => [pool.baseMint, pool.quoteMint, pool.address].includes(raw);
    let baseList: SolanaPool[];

    const tabSource =
      activeTab === "all"
        ? allDedupedPools
        : activeTab === "watchlist"
          ? watchlistedPools
          : activeTab === "top-solana"
            ? (topQuery.data ?? [])
            : activeTab === "rwa"
              ? (rwaQuery.data ?? [])
              : (memeQuery.data ?? []);

    if (trimmed.length > 0 && !trimmed.startsWith("/")) {
      const seen = new Set<string>();
      const merged: SolanaPool[] = [];
      // Always search globally across all pools (even if Watchlist tab is active!) so users never hit false empty states
      for (const p of allDedupedPools) {
        const hay =
          `${p.baseSymbol} ${p.quoteSymbol} ${p.name} ${p.dexName} ${p.address}`.toLowerCase();
        if ((addressQuery ? exact(p) : hay.includes(trimmed)) && !seen.has(p.address)) {
          seen.add(p.address);
          merged.push(p);
        }
      }
      if (searchRemoteQuery.data?.pools) {
        for (const p of searchRemoteQuery.data.pools) {
          const hay =
            `${p.baseSymbol} ${p.quoteSymbol} ${p.name} ${p.dexName} ${p.address}`.toLowerCase();
          if (
            (addressQuery ? exact(p) : debouncedQuery.toLowerCase() === trimmed || hay.includes(trimmed)) &&
            !seen.has(p.address)
          ) {
            seen.add(p.address);
            merged.push(p);
          }
        }
      }
      baseList = merged;
    } else {
      baseList = tabSource;
    }

    if (!sortKey) return baseList;
    const sorted = [...baseList];
    const dir = sortDir === "asc" ? 1 : -1;
    sorted.sort((a, b) => {
      if (sortKey === "symbol") {
        return a.baseSymbol.localeCompare(b.baseSymbol) * dir;
      }
      const left = a[sortKey], right = b[sortKey];
      if (left == null || right == null) return Number(left == null) - Number(right == null);
      return (left - right) * dir;
    });
    return sorted;
  }, [
    searchQuery,
    activeTab,
    allDedupedPools,
    watchlistedPools,
    topQuery.data,
    rwaQuery.data,
    memeQuery.data,
    searchRemoteQuery.data,
    debouncedQuery,
    sortKey,
    sortDir,
  ]);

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

    if (
      (q === "/" || q.startsWith("/load") || q.startsWith("/open")) &&
      savedWorkspaces.length > 0
    ) {
      const loadArg = q.replace(/^\/(?:load|open)\s*/, "").trim();
      for (const ws of savedWorkspaces) {
        if (!loadArg || ws.name.toLowerCase().includes(loadArg)) {
          out.push({
            id: `ws:${ws.id ?? ws.name}`,
            command: `/load ${ws.name}`,
            example: `${ws.graph.nodes.length} ${locale === "vi" ? "nút" : "nodes"}`,
            label: t(
              `Mở lại workspace "${ws.name}"`,
              `Load saved workspace "${ws.name}"`
            ),
            executeRaw: `/load ${ws.name}`,
          });
        }
      }
    }

    return out;
  }, [isCommandMode, searchQuery, locale, savedWorkspaces, t]);

  const handleSortClick = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((prev) => (prev === "desc" ? "asc" : "desc"));
    } else {
      setSortKey(key);
      setSortDir(key === "symbol" ? "asc" : "desc");
    }
  };

  const handleSelectAndClose = (pool: SolanaPool) => {
    if (pickerMode === "add-tab" && onAddPoolTab) {
      onAddPoolTab(pool);
    } else {
      onSelectPool(pool);
    }
    closePopover();
  };

  const executeCommandEntry = (entry: CommandPaletteEntry) => {
    if (entry.prefillOnly) {
      const nextText = `${entry.command} `;
      setSearchQuery(nextText);
      requestAnimationFrame(() => {
        const el = inputRef.current;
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

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!isCommandMode) {
      if (e.key === "Enter" && displayedPools.length > 0) {
        e.preventDefault();
        handleSelectAndClose(displayedPools[0]);
      }
      return;
    }
    if (e.key === "Tab" && commandEntries.length > 0) {
      e.preventDefault();
      const first = commandEntries[0];
      if (first) setSearchQuery(`${first.command} `);
      return;
    }
    if (e.key === "Enter") {
      const exact = parseSlashCommand(searchQuery);
      if (exact && onRunSlashCommand && !(exact.kind === "load" && !exact.name)) {
        e.preventDefault();
        onRunSlashCommand(exact);
        setSearchQuery("");
        setOpen(false);
      }
    }
  };

  const trimmedCoinQuery = !isCommandMode ? searchQuery.trim() : "";
  const isSearchingRemote =
    trimmedCoinQuery.length >= 2 &&
    (searchRemoteQuery.isFetching || trimmedCoinQuery !== debouncedQuery);

  const searching = trimmedCoinQuery.length >= 2;
  const searchUnavailable = searching && !isSearchingRemote && searchRemoteQuery.isError;
  const isLoadingTab =
    activeTab === "all"
      ? topQuery.isPending && allDedupedPools.length === 0
      : activeTab === "top-solana"
        ? topQuery.isPending
        : activeTab === "rwa"
          ? rwaQuery.isPending
          : activeTab === "meme"
            ? memeQuery.isPending
            : false;

  const hasErrorTab =
    activeTab === "all"
      ? topQuery.isError && allDedupedPools.length === 0
      : activeTab === "top-solana"
        ? topQuery.isError
        : activeTab === "rwa"
          ? rwaQuery.isError
          : activeTab === "meme"
            ? memeQuery.isError
            : false;

  const tabs: Array<{ key: CoinPickerTabKey; label: string; count?: number }> = [
    { key: "all", label: t("Tất cả", "All") },
    { key: "top-solana", label: t("Pool nổi bật", "Top Pools") },
    { key: "rwa", label: t("RWA & Vàng", "RWA & Gold") },
    { key: "meme", label: t("Xu hướng", "Trending") },
    {
      key: "watchlist",
      label: t("Theo dõi", "Watchlist"),
      count: watchlistedPools.length,
    },
  ];

  const renderSortIcon = (key: SortKey) => {
    if (sortKey !== key) return null;
    return sortDir === "asc" ? (
      <ChevronUp className="h-3 w-3 text-accent" aria-hidden="true" />
    ) : (
      <ChevronDown className="h-3 w-3 text-accent" aria-hidden="true" />
    );
  };

  const getAriaSort = (
    key: SortKey
  ): "ascending" | "descending" | undefined => {
    if (sortKey !== key) return undefined;
    return sortDir === "asc" ? "ascending" : "descending";
  };

  const liveTick = useLiveMintTick(
    activePool?.baseMint ?? null,
    activePool?.address ?? null
  );
  const displayPriceUsd =
    typeof liveTick.priceUsd === "number" && liveTick.priceUsd > 0
      ? liveTick.priceUsd
      : (activePool?.priceUsd ?? 0);

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        if (!next && performance.now() - lastExternalOpenAtRef.current < 180) {
          return;
        }
        setOpen(next);
        if (!next) {
          setPickerMode("switch");
          setSearchQuery("");
          setDebouncedQuery("");
        }
      }}
    >
      <Popover.Trigger asChild>
        <button
          ref={triggerRef}
          type="button"
          aria-expanded={open}
          aria-haspopup="dialog"
          title={t(
            "Chọn cặp coin (⌘K) hoặc chạy lệnh (/)",
            "Switch coin (⌘K) or run slash command (/)"
          )}
          className={`inline-flex h-7 max-w-[216px] shrink-0 max-md:min-w-0 max-md:shrink max-md:px-1.5 items-center gap-1.5 rounded-[var(--radius-control)] border px-2.5 text-left transition ${
            open
              ? "border-border-focus bg-surface-3 text-white"
              : "border-border bg-surface-2 text-zinc-100 hover:border-border-focus hover:bg-surface-3"
          }`}
        >
          {activePool ? (
            <>
              <TokenAvatar
                symbol={activePool.baseSymbol}
                imageUrl={activePool.baseImageUrl}
                size={18}
              />
              <span className="truncate whitespace-nowrap text-xs font-semibold tracking-tight text-zinc-100">
                {activePool.baseSymbol}
                <span className="font-normal text-zinc-400">
                  /{activePool.quoteSymbol}
                </span>
              </span>
            </>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-xs text-zinc-300">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" aria-hidden="true" />
              <span>SOL/USDC</span>
            </span>
          )}
          <kbd className="ml-0.5 hidden shrink-0 rounded border border-border bg-surface-1 px-1.5 py-0.5 font-mono text-[10.5px] leading-none text-zinc-400 sm:inline">
            ⌘K
          </kbd>
          <ChevronDown
            className={`h-3.5 w-3.5 shrink-0 text-zinc-400 transition-transform ${
              open ? "rotate-180 text-accent" : ""
            }`}
            aria-hidden="true"
          />
        </button>
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Content
          ref={contentRef}
          side="bottom"
          align="start"
          sideOffset={8}
          collisionPadding={12}
          onPointerDownOutside={(e) => {
            if (performance.now() - lastExternalOpenAtRef.current < 180) {
              e.preventDefault();
              return;
            }
            const target = e.target;
            if (
              target instanceof Element &&
              target.closest("[data-dock-add-tab-menu]")
            ) {
              e.preventDefault();
            }
          }}
          onInteractOutside={(e) => {
            if (performance.now() - lastExternalOpenAtRef.current < 180) {
              e.preventDefault();
              return;
            }
            const target = e.target;
            if (
              target instanceof Element &&
              target.closest("[data-dock-add-tab-menu]")
            ) {
              e.preventDefault();
            }
          }}
          onFocusOutside={(e) => {
            if (performance.now() - lastExternalOpenAtRef.current < 180) {
              e.preventDefault();
            }
          }}
          onEscapeKeyDown={() => {
            closePopover();
            triggerRef.current?.focus();
          }}
          className="z-[110] mt-1.5 w-[min(94vw,660px)] overflow-hidden rounded-[var(--radius-panel)] border border-border bg-surface-2 shadow-2xl outline-none"
        >
          <Command
            shouldFilter={false}
            loop
            label={t("Chọn thị trường hoặc lệnh", "Coin picker and slash commands")}
            className="flex flex-col"
          >
            {/* Top Search / Slash Command Input */}
            <div className="flex items-center gap-2 border-b border-border bg-surface-1 px-3 py-2">
              {isCommandMode ? (
                <Terminal className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
              ) : (
                <Search className="h-4 w-4 shrink-0 text-zinc-400" aria-hidden="true" />
              )}
              <Command.Input
                ref={inputRef}
                value={searchQuery}
                onValueChange={setSearchQuery}
                onKeyDown={handleInputKeyDown}
                placeholder={t(
                  "Tìm coin (SOL, NVDAx, JUP...) hoặc gõ / để chạy lệnh nhanh...",
                  "Search coins (SOL, NVDAx, JUP...) or type / for quick commands..."
                )}
                aria-label={t("Tìm coin hoặc gõ lệnh", "Search coins or slash commands")}
                className="min-w-0 flex-1 bg-transparent text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
              />
              {searchRemoteQuery.isFetching && !isCommandMode && (
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-accent" aria-hidden="true" />
              )}
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery("");
                    inputRef.current?.focus();
                  }}
                  aria-label={t("Xóa tìm kiếm", "Clear search")}
                  className="inline-flex h-6 w-6 items-center justify-center rounded-[var(--radius-control)] text-zinc-400 transition hover:bg-surface-3 hover:text-zinc-100"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleRefreshAll()}
                disabled={refreshingAll}
                title={t("Làm mới giá pools", "Refresh pool prices")}
                aria-label={t("Làm mới giá pools", "Refresh pool prices")}
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-zinc-400 transition hover:bg-surface-3 hover:text-zinc-100 disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${refreshingAll ? "animate-spin text-accent" : ""}`}
                  aria-hidden="true"
                />
              </button>
            </div>

            {isCommandMode ? (
              /* Raycast "/" Slash-Command Palette (powered by cmdk) */
              <Command.List className="daneon-scroll max-h-[380px] overflow-y-auto p-2">
                <Command.Empty className="px-3 py-8 text-center text-xs text-zinc-400">
                  {t(
                    "Gõ /compare $SOL $ETH $JUP, /ai-meme, /whale $SOL, /save, /load hoặc /reset",
                    "Try /compare $SOL $ETH $JUP, /ai-meme, /whale $SOL, /save, /load, or /reset"
                  )}
                </Command.Empty>
                {commandEntries.length > 0 && (
                  <Command.Group
                    heading={
                      <span className="px-2 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                        {t("Lệnh nhanh DaNeon", "DaNeon Slash Commands")}
                      </span>
                    }
                  >
                    {commandEntries.map((entry) => (
                      <Command.Item
                        key={entry.id}
                        value={`${entry.command} ${entry.label}`}
                        onSelect={() => executeCommandEntry(entry)}
                        className="mt-1 flex cursor-pointer items-center justify-between gap-3 rounded-[var(--radius-control)] px-2.5 py-2 text-xs text-zinc-200 transition data-[selected=true]:bg-surface-3 data-[selected=true]:text-white hover:bg-surface-3"
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span className="shrink-0 rounded-[var(--radius-control)] border border-border-focus/40 bg-accent/10 px-2 py-0.5 font-mono text-[11px] font-semibold text-accent">
                            {entry.command}
                          </span>
                          <span className="truncate text-xs text-zinc-300">
                            {entry.label}
                          </span>
                        </div>
                        <span className="hidden shrink-0 font-mono text-[11px] text-zinc-400 sm:inline">
                          {entry.example}
                        </span>
                      </Command.Item>
                    ))}
                  </Command.Group>
                )}
              </Command.List>
            ) : (
              <>
                {pickerMode === "add-tab" && (
                  <div className="flex items-center justify-between gap-2 border-b border-border bg-accent/10 px-3 py-1.5 text-[11px] font-medium text-accent">
                    <span className="inline-flex items-center gap-1.5">
                      <Plus className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>
                        {t(
                          "Chọn coin để mở tab mới",
                          "Select a coin to open in a new tab"
                        )}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => setPickerMode("switch")}
                      className="rounded px-1.5 py-0.5 text-[11px] text-zinc-300 transition hover:bg-surface-3 hover:text-white"
                    >
                      {t("Đổi coin chính", "Switch main")}
                    </button>
                  </div>
                )}

                {/* Category Tabs */}
                <div
                  role="tablist"
                  aria-label={t("Danh mục thị trường", "Market categories")}
                  className="flex items-center gap-1 border-b border-border bg-surface-1 px-2.5 py-1.5"
                >
                  {tabs.map((tab) => {
                    const isActive = activeTab === tab.key;
                    return (
                      <button
                        key={tab.key}
                        type="button"
                        role="tab"
                        aria-selected={isActive}
                        onClick={() => {
                          setActiveTab(tab.key);
                          if (searchQuery) {
                            setSearchQuery("");
                            setDebouncedQuery("");
                          }
                        }}
                        className={`inline-flex items-center gap-1 rounded-[var(--radius-control)] px-2.5 py-1 text-[11px] font-medium transition ${
                          isActive
                            ? "bg-accent/15 text-accent"
                            : "text-zinc-400 hover:bg-surface-3 hover:text-zinc-100"
                        }`}
                      >
                        <span>{tab.label}</span>
                        {typeof tab.count === "number" && tab.count > 0 && (
                          <span className="rounded bg-surface-3 px-1 font-mono text-[11px] tabular-nums text-zinc-300">
                            {tab.count}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>

                {/* Accessible Sortable Market Table */}
                <div className="daneon-scroll max-h-[380px] overflow-y-auto">
                  {(searchUnavailable || (searching && searchRemoteQuery.data?.stale)) && displayedPools.length > 0 && (
                    <p role="status" className="px-3 py-2 text-[11px] text-amber-300">
                      {t("CoinGecko chưa trả kết quả mới. Đang hiện dữ liệu đã lưu.", "CoinGecko search unavailable. Showing cached matches.")}
                    </p>
                  )}
                  {(!searching && isLoadingTab) || (displayedPools.length === 0 && isSearchingRemote) ? (
                    <div className="p-4">
                      <PanelState status="loading" />
                    </div>
                  ) : (searching ? searchUnavailable && !displayedPools.length : hasErrorTab) ? (
                    <div className="p-4">
                      <PanelState
                        status="error"
                        title={searchUnavailable ? t("CoinGecko tạm thời không trả kết quả. Thử lại sau.", "CoinGecko search unavailable. Retry shortly.") : undefined}
                        onRetry={() => void handleRefreshAll()}
                      />
                    </div>
                  ) : displayedPools.length === 0 ? (
                    <div className="p-4">
                      <PanelState
                        status="empty"
                        title={
                          !searching && activeTab === "watchlist"
                            ? t(
                                "Chưa có coin nào trong danh sách theo dõi",
                                "No watchlisted pools yet"
                              )
                            : t("Không tìm thấy cặp giao dịch", "No matching pools found")
                        }
                      />
                    </div>
                  ) : (
                    <table className="w-full border-collapse text-left text-xs">
                      <thead className="sticky top-0 z-10 border-b border-border bg-surface-1 text-[11px] font-medium text-zinc-400">
                        <tr>
                          <th scope="col" aria-sort={getAriaSort("symbol")} className="py-2 pl-3 pr-2">
                            <button
                              type="button"
                              onClick={() => handleSortClick("symbol")}
                              className="inline-flex items-center gap-1 transition hover:text-zinc-100"
                            >
                              <span>{t("Cặp / DEX", "Pair / DEX")}</span>
                              {renderSortIcon("symbol")}
                            </button>
                          </th>
                          <th scope="col" aria-sort={getAriaSort("priceUsd")} className="px-2 py-2 text-right">
                            <button
                              type="button"
                              onClick={() => handleSortClick("priceUsd")}
                              className="inline-flex items-center justify-end gap-1 transition hover:text-zinc-100"
                            >
                              <span>{t("Giá", "Price")}</span>
                              {renderSortIcon("priceUsd")}
                            </button>
                          </th>
                          <th scope="col" aria-sort={getAriaSort("priceChange24h")} className="px-2 py-2 text-right">
                            <button
                              type="button"
                              onClick={() => handleSortClick("priceChange24h")}
                              className="inline-flex items-center justify-end gap-1 transition hover:text-zinc-100"
                            >
                              <span>24h</span>
                              {renderSortIcon("priceChange24h")}
                            </button>
                          </th>
                          <th scope="col" aria-sort={getAriaSort("volume24hUsd")} className="hidden px-2 py-2 text-right sm:table-cell">
                            <button
                              type="button"
                              onClick={() => handleSortClick("volume24hUsd")}
                              className="inline-flex items-center justify-end gap-1 transition hover:text-zinc-100"
                            >
                              <span>{t("KL 24h", "24h Vol")}</span>
                              {renderSortIcon("volume24hUsd")}
                            </button>
                          </th>
                          <th scope="col" aria-sort={getAriaSort("reserveUsd")} className="hidden px-2 py-2 text-right md:table-cell">
                            <button
                              type="button"
                              onClick={() => handleSortClick("reserveUsd")}
                              className="inline-flex items-center justify-end gap-1 transition hover:text-zinc-100"
                            >
                              <span>TVL</span>
                              {renderSortIcon("reserveUsd")}
                            </button>
                          </th>
                          <th scope="col" className="py-2 pl-1 pr-3 text-right">
                            <span className="sr-only">{t("Thao tác", "Actions")}</span>
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border font-mono tabular-nums">
                        {displayedPools.map((pool) => {
                          const isSelected = activePool?.address === pool.address;
                          const isWatched = watchlistSet.has(pool.address);
                          const isUp = pool.priceChange24h == null ? null : pool.priceChange24h >= 0;
                          const isSuspicious =
                            Array.isArray(pool.suspiciousFlags) &&
                            pool.suspiciousFlags.length > 0;
                          const rowPriceUsd =
                            isSelected && displayPriceUsd > 0
                              ? displayPriceUsd
                              : pool.priceUsd;

                          return (
                            <tr
                              key={pool.address}
                              onClick={() => handleSelectAndClose(pool)}
                              className={`cursor-pointer transition ${
                                isSelected
                                  ? "bg-accent/10 text-white"
                                  : "text-zinc-200 hover:bg-surface-3/80"
                              }`}
                            >
                              <td className="py-2 pl-3 pr-2 font-sans">
                                <div className="flex items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onToggleWatchlist(pool);
                                    }}
                                    aria-label={
                                      isWatched
                                        ? t("Bỏ theo dõi", "Remove from watchlist")
                                        : t("Theo dõi", "Add to watchlist")
                                    }
                                    className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--radius-control)] transition ${
                                      isWatched
                                        ? "text-amber-400 hover:bg-surface-3"
                                        : "text-zinc-500 hover:bg-surface-3 hover:text-zinc-200"
                                    }`}
                                  >
                                    <Star
                                      className={`h-3.5 w-3.5 ${isWatched ? "fill-amber-400" : ""}`}
                                      aria-hidden="true"
                                    />
                                  </button>
                                  <TokenAvatar
                                    symbol={pool.baseSymbol}
                                    imageUrl={pool.baseImageUrl}
                                    size={22}
                                  />
                                  <div className="min-w-0">
                                    <div className="flex min-w-0 items-center gap-1.5">
                                      <span className="truncate text-xs font-semibold text-zinc-100">
                                        {pool.baseSymbol}
                                        <span className="font-normal text-zinc-400">
                                          /{pool.quoteSymbol}
                                        </span>
                                      </span>
                                      {isSuspicious && (
                                        <span
                                          data-testid="pool-spoof-badge"
                                          className="shrink-0 rounded border border-down/40 bg-down/15 px-1.5 py-0.5 font-mono text-[11px] font-semibold leading-none text-down"
                                        >
                                          {t("⚠ GIẢ MẠO", "⚠ SPOOF")}
                                        </span>
                                      )}
                                    </div>
                                    <div className="truncate text-[11px] text-zinc-400">
                                      {shortenDex(pool.dexName)}
                                    </div>
                                  </div>
                                </div>
                              </td>
                              <td className="px-2 py-2 text-right text-xs text-zinc-100">
                                {formatTokenPrice(rowPriceUsd)}
                              </td>
                              <td
                                className={`px-2 py-2 text-right text-xs font-medium ${
                                  isUp == null ? "text-zinc-400" : isUp ? "text-up" : "text-down"
                                }`}
                              >
                                {formatSignedPct(pool.priceChange24h)}
                                <span className="mt-0.5 block whitespace-nowrap text-[10px] font-normal text-zinc-400 sm:hidden">
                                  {t("TK", "Liq")} {pool.reserveUsd > 0 ? formatUsdCompact(pool.reserveUsd) : "—"}
                                </span>
                              </td>
                              <td className="hidden px-2 py-2 text-right text-xs text-zinc-300 sm:table-cell">
                                {formatUsdCompact(pool.volume24hUsd)}
                              </td>
                              <td className="hidden px-2 py-2 text-right text-xs text-zinc-400 md:table-cell">
                                {formatUsdCompact(pool.reserveUsd)}
                              </td>
                              <td className="py-2 pl-1 pr-3 text-right">
                                {onAddPoolTab && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onAddPoolTab(pool);
                                      closePopover();
                                    }}
                                    title={t(
                                      `Mở ${pool.baseSymbol} trong tab mới`,
                                      `Open ${pool.baseSymbol} as new tab`
                                    )}
                                    aria-label={t(
                                      `Mở ${pool.baseSymbol} trong tab mới`,
                                      `Open ${pool.baseSymbol} as new tab`
                                    )}
                                    className="inline-flex h-6 w-6 items-center justify-center rounded-[var(--radius-control)] border border-border bg-surface-1 text-zinc-300 transition hover:border-border-focus hover:bg-surface-3 hover:text-accent"
                                  >
                                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                                  </button>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )}
                </div>
              </>
            )}

            {/* Keyboard Shortcut Footer */}
            <div className="hidden sm:flex items-center justify-between border-t border-border bg-surface-1 px-3 py-1.5 text-[11px] text-zinc-400">
              <span>
                <kbd className="rounded border border-border bg-surface-2 px-1 py-0.5 font-mono text-[11px] text-zinc-300">
                  ⌘K
                </kbd>{" "}
                {t("Token", "Coins")} ·{" "}
                <kbd className="rounded border border-border bg-surface-2 px-1 py-0.5 font-mono text-[11px] text-zinc-300">
                  /
                </kbd>{" "}
                {t("Lệnh", "Commands")} ·{" "}
                <kbd className="rounded border border-border bg-surface-2 px-1 py-0.5 font-mono text-[11px] text-zinc-300">
                  Esc
                </kbd>
              </span>
              {!isCommandMode && onAddPoolTab && (
                <span className="hidden sm:inline">
                  {t("+ để mở thêm tab", "+ opens extra tab")}
                </span>
              )}
            </div>
          </Command>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
