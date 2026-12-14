"use client";

import { hasDemoWriteLock } from "@/lib/demo/reconcile";

import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import * as Popover from "@radix-ui/react-popover";
import {
  AlertCircle,
  ArrowRight,
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  Eye,
  Loader2,
  LogOut,
  PieChart,
  RotateCcw,
  Search,
  Wallet,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { CoinIcon, unwrapCanonicalMint } from "@/components/ui/CoinIcon";
import { formatSignedUsd, formatUsdCompact } from "@/lib/format";
import { useLanguage } from "@/lib/i18n";
import { useLiveMintPrices } from "@/lib/live-tick-hub";
import {
  buildSafePoolPricesByMint,
  computePaperPortfolioStats,
  sanitizePositionPoolAddress,
} from "@/lib/paper-wallet";
import {
  PORTFOLIO_SOL_MINT,
  PORTFOLIO_USDC_MINT,
  demoPriceSources,
} from "@/lib/portfolio-analytics";
import {
  DEMO_WATCH_WALLETS,
  buildWalletSurgeryPrompt,
  detectInjectedSolanaWallets,
  formatHoldingAmount,
  isValidSolDomain,
  isValidSolanaPubkey,
  shortenSolanaAddress,
  type DetectedSolanaWallet,
  type SolanaInjectedProvider,
  type SolanaWalletPortfolio,
} from "@/lib/solana-wallet-client";
import { useWorkbenchStore } from "@/store/workbenchStore";

export interface ConnectedWalletState {
  address: string;
  mode: "connected" | "watch";
  walletName: string;
  provider: SolanaInjectedProvider | null;
  portfolio: SolanaWalletPortfolio | null;
}

export interface AccountModePopoverProps {
  wallet: ConnectedWalletState | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onWalletChange: (next: ConnectedWalletState | null) => void;
  onSimulateWallet: (prompt: string) => void;
  onOpenPortfolio?: () => void;
  externalInspectAddress?: { address: string; seq: number } | null;
}

function formatCompactQty(amount: number): string {
  if (!Number.isFinite(amount)) return "0";
  const abs = Math.abs(amount);
  const maxFrac = abs >= 100 ? 2 : abs >= 0.01 ? 4 : 6;
  return amount.toLocaleString("en-US", { maximumFractionDigits: maxFrac });
}

function formatUsdClean(value: number): string {
  if (!Number.isFinite(value)) return "$0";
  const clean = Math.abs(value) < 0.005 ? 0 : value;
  const isWhole = Math.abs(clean - Math.round(clean)) < 0.005;
  return `$${clean.toLocaleString("en-US", {
    minimumFractionDigits: isWhole ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatHeaderUsdCompact(value: number): string {
  if (!Number.isFinite(value)) return "$0";
  const clean = Math.abs(value) < 0.005 ? 0 : value;
  const abs = Math.abs(clean);
  const sign = clean < 0 ? "-" : "";
  if (abs >= 1_000_000_000) {
    const scaled = abs / 1_000_000_000;
    return `${sign}$${scaled >= 10 ? Math.round(scaled) : Number(scaled.toFixed(1))}B`;
  }
  if (abs >= 1_000_000) {
    const scaled = abs / 1_000_000;
    return `${sign}$${scaled >= 10 ? Math.round(scaled) : Number(scaled.toFixed(1))}M`;
  }
  if (abs >= 1_000) {
    const scaled = abs / 1_000;
    return `${sign}$${scaled >= 10 ? Math.round(scaled) : Number(scaled.toFixed(1))}K`;
  }
  return `${sign}$${Math.round(abs)}`;
}

function pricedSubtotal(portfolio: SolanaWalletPortfolio, compact = false) {
  const count = portfolio.unpricedCount ?? 0;
  if (count > 0 && count === portfolio.tokenCount) return "—";
  const usd = compact ? formatHeaderUsdCompact(portfolio.totalValueUsd) : formatUsdCompact(portfolio.totalValueUsd);
  return count ? "≥ " + usd : usd;
}

export function AccountModePopover({
  wallet,
  open,
  onOpenChange,
  onWalletChange,
  onSimulateWallet,
  onOpenPortfolio,
  externalInspectAddress,
}: AccountModePopoverProps) {
  const { locale, t } = useLanguage();
  const tradingMode = useWorkbenchStore((s) => s.tradingMode);
  const setTradingMode = useWorkbenchStore((s) => s.setTradingMode);
  const paperWallet = useWorkbenchStore((s) => s.paperWallet);
  const paperWalletUnsaved = useWorkbenchStore((s) => s.paperWalletUnsaved);
  const demoReadOnly = paperWallet.readOnly || !hasDemoWriteLock();
  const unsavedWarning = paperWallet.readOnly
    ? t("Không đọc được đầy đủ ví hoặc chiến lược Demo. Chỉ có thể xem dữ liệu. Kiểm tra bộ nhớ và tải lại trang.",
        "The Demo wallet or run history is incomplete. This view is read only. Check browser storage and reload.")
    : demoReadOnly
      ? t("Demo chỉ đọc. Hãy mở bằng HTTPS trên trình duyệt hỗ trợ Web Locks.",
          "Demo is read only. Use HTTPS and a browser with Web Locks support.")
      : t("Chưa xác nhận được thay đổi Demo. Hãy tải lại và kiểm tra số dư cùng lịch sử trước khi thử lại.",
          "Could not confirm the Demo change. Reload and review your balance and runs before retrying.");
  useEffect(() => {
    if (paperWalletUnsaved) toast.warning(unsavedWarning, { id: "demo-unsaved" });
    else toast.dismiss("demo-unsaved");
  }, [paperWalletUnsaved, unsavedWarning]);
  const resetPaperWalletState = useWorkbenchStore((s) => s.resetPaperWalletState);
  const pools = useWorkbenchStore((s) => s.pools);
  const coingeckoModeLabel = useWorkbenchStore((s) => s.coingeckoModeLabel);
  const walletRefreshSeq = useWorkbenchStore((s) => s.walletRefreshSeq);

  const [detectedWallets, setDetectedWallets] = useState<DetectedSolanaWallet[]>([]);
  const [addressInput, setAddressInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedAddr, setCopiedAddr] = useState(false);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const demoTabRef = useRef<HTMLButtonElement | null>(null);
  const realTabRef = useRef<HTMLButtonElement | null>(null);
  const lastExternalSeqRef = useRef(0);
  const lastRefreshSeqRef = useRef(walletRefreshSeq);
  const portfolioAbortRef = useRef<AbortController | null>(null);
  const portfolioSeqRef = useRef(0);

  const idPrefix = useId();
  const watchInputId = `${idPrefix}-watch-address`;
  const demoTabId = `${idPrefix}-tab-demo`;
  const realTabId = `${idPrefix}-tab-real`;
  const demoPanelId = `${idPrefix}-panel-demo`;
  const realPanelId = `${idPrefix}-panel-real`;

  const poolsByAddress = useMemo(
    () => new Map(pools.map((p) => [p.address, p])),
    [pools]
  );

  const poolImageByMint = useMemo(() => {
    const map: Record<string, string> = {};
    for (const p of pools) {
      if (p.baseMint && p.baseImageUrl && !map[p.baseMint]) {
        map[p.baseMint] = p.baseImageUrl;
      }
    }
    return map;
  }, [pools]);

  const resolveMintImage = useCallback(
    (mint?: string | null): string | null => {
      if (!mint) return null;
      if (poolImageByMint[mint]) return poolImageByMint[mint];
      const canonical = unwrapCanonicalMint(mint);
      if (canonical && poolImageByMint[canonical]) {
        return poolImageByMint[canonical];
      }
      return null;
    },
    [poolImageByMint]
  );

  // Spot and locked inventory share the underlying token price.
  const heldEntries = useMemo(
    () =>
      demoPriceSources(paperWallet.positions)
        .map((pos) => ({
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

  const demoHoldings = useMemo(() => {
    const items: Array<{
      mint: string;
      symbol: string;
      amount: number;
      valueUsd: number;
      isDebt?: boolean;
    }> = [];
    if (stats.usdcBalance > 0.01) {
      items.push({
        mint: PORTFOLIO_USDC_MINT,
        symbol: "USDC",
        amount: stats.usdcBalance,
        valueUsd: stats.usdcBalance,
      });
    }
    for (const pos of stats.positions) {
      if (pos.amount > 0 && pos.marketValueUsd > 0.005) {
        items.push({
          mint: pos.mint,
          symbol: pos.symbol,
          amount: pos.amount,
          valueUsd: pos.marketValueUsd,
        });
      } else if (pos.marketValueUsd < 0) {
        items.push({
          mint: pos.mint,
          symbol: pos.symbol,
          amount: Math.abs(pos.amount),
          valueUsd: pos.marketValueUsd,
          isDebt: true,
        });
      }
    }
    return items
      .sort((a, b) => Math.abs(b.valueUsd) - Math.abs(a.valueUsd))
      .slice(0, 5);
  }, [stats.usdcBalance, stats.positions]);

  // Detect browser Solana wallets asynchronously when popover opens
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (!cancelled) {
        setDetectedWallets(detectInjectedSolanaWallets());
      }
    });
    return () => {
      cancelled = true;
    };
  }, [open]);

  // Capture-phase outside pointerdown dismissal guard (works over React Flow & Dockview)
  useEffect(() => {
    if (!open) return;
    const handleCapturePointerDown = (e: PointerEvent) => {
      const target = e.target;
      if (!(target instanceof Node)) return;
      if (triggerRef.current?.contains(target)) return;
      if (contentRef.current?.contains(target)) return;
      onOpenChange(false);
    };
    document.addEventListener("pointerdown", handleCapturePointerDown, true);
    return () => {
      document.removeEventListener("pointerdown", handleCapturePointerDown, true);
    };
  }, [open, onOpenChange]);

  // Provider prompts and response parsing can finish after a newer wallet selection.
  const invalidatePortfolio = useCallback(() => {
    const seq = ++portfolioSeqRef.current;
    portfolioAbortRef.current?.abort();
    portfolioAbortRef.current = null;
    return seq;
  }, []);

  useEffect(() => () => {
    invalidatePortfolio();
  }, [invalidatePortfolio]);

  const fetchWalletPortfolio = useCallback(
    async (
      address: string,
      opts: {
        mode: "connected" | "watch";
        walletName: string;
        provider: SolanaInjectedProvider | null;
      }
    ) => {
      const seq = invalidatePortfolio();
      const clean = address.trim();
      const isSolDomain = isValidSolDomain(clean);
      if (!isValidSolanaPubkey(clean) && !isSolDomain) {
        const msg =
          locale === "vi"
            ? "Địa chỉ ví Solana (base58) hoặc tên miền .sol không hợp lệ."
            : "Invalid Solana base58 public key or .sol domain.";
        setLoading(false);
        setErrorMsg(msg);
        toast.error(msg);
        return;
      }

      const controller = new AbortController();
      portfolioAbortRef.current = controller;
      const { signal } = controller;
      const isCurrent = () => seq === portfolioSeqRef.current && !signal.aborted;
      setLoading(true);
      setErrorMsg(null);
      try {
        const res = await fetch(
          `/api/solana-wallet?address=${encodeURIComponent(clean)}`,
          { signal }
        );
        if (!isCurrent()) return;
        const data = await res.json();
        if (!isCurrent()) return;
        if (!res.ok) {
          throw new Error(
            typeof data?.error === "string"
              ? data.error
              : locale === "vi"
                ? `Lỗi Solana RPC (HTTP ${res.status})`
                : `Wallet RPC returned HTTP ${res.status}`
          );
        }
        const portfolio = data as SolanaWalletPortfolio;
        if (!isValidSolanaPubkey(portfolio.address) || (!isSolDomain && portfolio.address !== clean) ||
            (opts.mode === "connected" && opts.provider?.publicKey?.toBase58() !== clean)) {
          throw new Error(locale === "vi" ? "Địa chỉ ví đã thay đổi. Hãy kết nối lại." : "Wallet changed. Reconnect.");
        }
        const resolvedAddress = portfolio.address;
        const displayName = isSolDomain ? clean.toLowerCase() : opts.walletName;
        onWalletChange({
          address: resolvedAddress,
          mode: opts.mode,
          walletName: displayName,
          provider: opts.provider,
          portfolio,
        });
        setTradingMode("real");
        toast.success(
          locale === "vi"
            ? `Đã tải ví ${isSolDomain ? clean.toLowerCase() : shortenSolanaAddress(resolvedAddress)} (${pricedSubtotal(portfolio)})`
            : `Loaded wallet ${isSolDomain ? clean.toLowerCase() : shortenSolanaAddress(resolvedAddress)} (${pricedSubtotal(portfolio)})`
        );
      } catch (err) {
        if (!isCurrent()) return;
        const msg =
          err instanceof Error
            ? err.message
            : locale === "vi"
              ? "Không thể đọc số dư ví Solana Mainnet."
              : "Failed to fetch Solana wallet balances.";
        setErrorMsg(msg);
        toast.error(msg);
      } finally {
        if (isCurrent()) {
          portfolioAbortRef.current = null;
          setLoading(false);
        }
      }
    },
    [invalidatePortfolio, locale, onWalletChange, setTradingMode]
  );

  // Allow clicking any Top-3 Whale address on a panel to open & inspect that wallet live
  useEffect(() => {
    if (!externalInspectAddress) return;
    if (externalInspectAddress.seq === lastExternalSeqRef.current) return;
    const addr = externalInspectAddress.address.trim();
    if (!addr) return;

    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled) return;
      lastExternalSeqRef.current = externalInspectAddress.seq;
      setTradingMode("real");
      onOpenChange(true);
      setAddressInput(addr);
      void fetchWalletPortfolio(addr, {
        mode: "watch",
        walletName: "Whale Watch",
        provider: null,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [externalInspectAddress, onOpenChange, fetchWalletPortfolio, setTradingMode]);

  // Parent callbacks are recreated on every market tick. A tick must not
  // cancel a pending balance read or restore a previously disconnected wallet.
  const finishRefresh = useEffectEvent((address: string, fresh: SolanaWalletPortfolio | null) => {
    if (wallet?.address !== address) return;
    if (!fresh) {
      toast.warning(t("Chưa cập nhật được số dư. Kiểm tra ví trước khi gửi lệnh tiếp.",
        "Balances could not be refreshed. Check your wallet before the next order."));
      return;
    }
    if ((fresh.balanceSlot ?? 0) >= (wallet.portfolio?.balanceSlot ?? 0)) {
      onWalletChange({ ...wallet, portfolio: fresh });
    }
  });
  const address = wallet?.address;
  useEffect(() => {
    if (walletRefreshSeq === lastRefreshSeqRef.current) return;
    lastRefreshSeqRef.current = walletRefreshSeq;
    if (!address) return;
    const seq = portfolioSeqRef.current;
    const controller = new AbortController();
    const minSlot = useWorkbenchStore.getState().liveTrades.reduce((max, tr) =>
      tr.walletAddress === address && (tr.confirmationStatus === "confirmed" || tr.confirmationStatus === "finalized") &&
        Number.isSafeInteger(tr.mainnetSlot) ? Math.max(max, tr.mainnetSlot ?? 0) : max, 0);
    const params = new URLSearchParams({ address });
    if (minSlot) params.set("minContextSlot", String(minSlot));
    fetch("/api/solana-wallet?" + params, { cache: "no-store", signal: controller.signal })
      .then(async res => {
        if (!res.ok) return null;
        const fresh: SolanaWalletPortfolio = await res.json();
        return fresh?.address === address && Number.isSafeInteger(fresh.balanceSlot) &&
          (fresh.balanceSlot ?? 0) >= minSlot ? fresh : null;
      })
      .then(fresh => {
        if (!controller.signal.aborted && seq === portfolioSeqRef.current) finishRefresh(address, fresh);
      }, () => {
        if (!controller.signal.aborted && seq === portfolioSeqRef.current) finishRefresh(address, null);
      });
    return () => controller.abort();
  }, [walletRefreshSeq, address]);

  const handleConnectBrowserWallet = async (detected: DetectedSolanaWallet) => {
    const seq = invalidatePortfolio();
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await detected.provider.connect();
      if (seq !== portfolioSeqRef.current) return;
      const pubkeyObj =
        (res && typeof res === "object" && "publicKey" in res
          ? res.publicKey
          : null) ?? detected.provider.publicKey;
      const addr = pubkeyObj?.toBase58?.() ?? "";
      if (!addr || !isValidSolanaPubkey(addr)) {
        throw new Error(
          locale === "vi"
            ? `${detected.name} không trả về địa chỉ ví hợp lệ.`
            : `${detected.name} did not return a valid public key.`
        );
      }
      await fetchWalletPortfolio(addr, {
        mode: "connected",
        walletName: detected.name,
        provider: detected.provider,
      });
    } catch (err) {
      if (seq !== portfolioSeqRef.current) return;
      setLoading(false);
      const msg =
        err instanceof Error
          ? err.message
          : locale === "vi"
            ? `Đã hủy kết nối tới ${detected.name}.`
            : `Connection to ${detected.name} was rejected.`;
      setErrorMsg(msg);
      toast.error(msg);
    }
  };

  const handleDisconnect = async () => {
    const seq = invalidatePortfolio();
    setLoading(false);
    try {
      if (wallet?.mode === "connected" && wallet.provider?.disconnect) {
        await wallet.provider.disconnect();
      }
    } catch {
      // Ignore provider disconnect errors
    }
    if (seq !== portfolioSeqRef.current) return;
    onWalletChange(null);
    setTradingMode("demo");
    setErrorMsg(null);
    toast.success(t("Đã ngắt kết nối ví.", "Wallet disconnected."));
  };

  const handleCopyAddress = async () => {
    if (!wallet?.address) return;
    try {
      await navigator.clipboard.writeText(wallet.address);
      setCopiedAddr(true);
      setTimeout(() => setCopiedAddr(false), 1500);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleSimulateClick = () => {
    if (!wallet?.address) return;
    const prompt = buildWalletSurgeryPrompt(wallet.address, wallet.walletName, locale);
    onOpenChange(false);
    onSimulateWallet(prompt);
  };

  const handleTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      if (tradingMode === "demo") {
        setTradingMode("real");
        realTabRef.current?.focus();
      } else {
        setTradingMode("demo");
        demoTabRef.current?.focus();
      }
    } else if (e.key === "Home") {
      e.preventDefault();
      setTradingMode("demo");
      demoTabRef.current?.focus();
    } else if (e.key === "End") {
      e.preventDefault();
      setTradingMode("real");
      realTabRef.current?.focus();
    }
  };

  const isDemo = tradingMode === "demo";
  const equityLabel = paperWallet.readOnly ? "—" : formatUsdClean(stats.totalEquityUsd);
  const hasVisiblePnl = !paperWallet.readOnly && stats.totalPnlUsd !== 0;
  const portfolio = wallet?.portfolio ?? null;

  const triggerTitle = isDemo
    ? t(
        "Tài khoản Demo · Nhấn để xem số dư hoặc chuyển sang ví Solana",
        "Demo account · Click to view holdings or switch to Solana wallet"
      )
    : wallet?.mode === "connected"
      ? t("Ví Solana đã kết nối", "Connected Solana wallet")
      : wallet?.mode === "watch"
        ? t("Ví Solana theo dõi (chỉ xem)", "Watched Solana wallet (read-only)")
        : t("Kết nối ví Solana hoặc theo dõi địa chỉ", "Connect a Solana wallet or watch an address");

  const triggerClass = isDemo
    ? "border-border bg-surface-0 text-zinc-100 hover:border-border-focus hover:bg-surface-3"
    : wallet?.mode === "connected"
      ? "border-zinc-700 bg-surface-2 text-zinc-100 hover:border-border-focus hover:bg-surface-3"
      : wallet?.mode === "watch"
        ? "border-border bg-surface-0 text-zinc-300 hover:border-border-focus hover:bg-surface-2 hover:text-zinc-100"
        : "border-border bg-surface-2 text-zinc-200 hover:border-border-focus hover:bg-surface-3 hover:text-white";

  const walletConnectControls = (
    <div className="space-y-3">
      {/* Browser Wallets */}
      <section>
        <div className="mb-1.5 text-[11px] font-medium text-zinc-400">
          {t("Ví trình duyệt", "Browser Wallets")}
        </div>
        {detectedWallets.length > 0 ? (
          <div className="grid grid-cols-2 gap-1.5">
            {detectedWallets.map((w) => (
              <button
                key={w.id}
                type="button"
                disabled={loading}
                onClick={() => void handleConnectBrowserWallet(w)}
                className="flex items-center justify-between rounded-[var(--radius-control)] border border-border bg-surface-1 px-2.5 py-2 text-left text-xs font-medium text-zinc-200 transition hover:border-border-focus hover:bg-surface-3 hover:text-white disabled:opacity-50"
              >
                <span className="truncate">{w.name}</span>
                <span
                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-up"
                  aria-hidden="true"
                />
              </button>
            ))}
          </div>
        ) : (
          <p className="text-[11.5px] text-zinc-400">
            {t("Chưa cài Phantom / Solflare", "Phantom / Solflare not installed")}
          </p>
        )}
      </section>

      {/* Watch Address / .sol */}
      <section className="border-t border-border pt-2.5">
        <label
          htmlFor={watchInputId}
          className="mb-1.5 block text-[11px] font-medium text-zinc-400"
        >
          {t("Theo dõi địa chỉ hoặc .sol", "Watch address or .sol")}
        </label>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void fetchWalletPortfolio(addressInput, {
              mode: "watch",
              walletName: t("Theo dõi", "Watch"),
              provider: null,
            });
          }}
          className="flex items-center gap-1.5"
        >
          <div className="relative flex-1">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500"
              aria-hidden="true"
            />
            <input
              id={watchInputId}
              type="text"
              value={addressInput}
              onChange={(e) => setAddressInput(e.target.value)}
              placeholder={t("Địa chỉ Solana hoặc .sol", "Solana address or .sol")}
              className="w-full rounded-[var(--radius-control)] border border-border bg-surface-1 py-1.5 pl-8 pr-2 font-mono text-[11px] text-zinc-100 placeholder:text-zinc-500 focus:border-border-focus focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={loading || addressInput.trim().length === 0}
            className="h-8 shrink-0 rounded-[var(--radius-control)] bg-btn-primary px-3 text-xs font-semibold text-btn-primary-fg transition hover:bg-btn-primary-hover disabled:bg-surface-3 disabled:text-zinc-500"
          >
            {t("Xem", "Watch")}
          </button>
        </form>

        {/* Quick sample watch addresses */}
        <div className="mt-2 divide-y divide-border/70 border-t border-border/70">
          {DEMO_WATCH_WALLETS.map((demo) => (
            <button
              key={demo.address}
              type="button"
              disabled={loading}
              onClick={() => {
                setAddressInput(demo.address);
                void fetchWalletPortfolio(demo.address, {
                  mode: "watch",
                  walletName: demo.label,
                  provider: null,
                });
              }}
              className="flex w-full items-center justify-between gap-2 px-1 py-1.5 text-left text-[11.5px] text-zinc-200 transition hover:bg-surface-3/60 hover:text-white disabled:opacity-50"
            >
              <span className="truncate font-medium">{demo.label}</span>
              <span className="shrink-0 whitespace-nowrap font-mono text-[11px] text-zinc-500">
                {demo.tag}
              </span>
            </button>
          ))}
        </div>
      </section>
    </div>
  );

  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger asChild>
        <button
          ref={triggerRef}
          type="button"
          data-testid="topbar-account-btn"
          data-account-mode={tradingMode}
          data-wallet-mode={wallet?.mode ?? "none"}
          aria-expanded={open}
          aria-haspopup="dialog"
          title={triggerTitle}
          className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-[var(--radius-control)] border px-2.5 text-[11.5px] font-medium transition ${triggerClass}`}
        >
          {isDemo ? (
            <>
              <span
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-up"
                aria-hidden="true"
              />
              <span className="font-semibold text-zinc-200">Demo</span>
              <span className="text-zinc-500" aria-hidden="true">
                ·
              </span>
              <span className="font-mono text-[11px] font-semibold tabular-nums text-zinc-100">
                {equityLabel}
              </span>
              <ChevronDown
                className="h-3.5 w-3.5 shrink-0 text-zinc-400"
                aria-hidden="true"
              />
            </>
          ) : wallet?.mode === "connected" ? (
            <>
              <Wallet
                className="h-3.5 w-3.5 shrink-0 text-up"
                aria-hidden="true"
              />
              <span className="font-mono text-[11px] font-medium tabular-nums text-zinc-100">
                {shortenSolanaAddress(wallet.address)}
              </span>
              {portfolio && (
                <span className="hidden font-mono text-[11px] tabular-nums text-zinc-400 sm:inline">
                  · {pricedSubtotal(portfolio, true)}
                </span>
              )}
              <ChevronDown
                className="h-3.5 w-3.5 shrink-0 text-zinc-400"
                aria-hidden="true"
              />
            </>
          ) : wallet?.mode === "watch" ? (
            <>
              <Eye
                className="h-3.5 w-3.5 shrink-0 text-zinc-400"
                aria-hidden="true"
              />
              <span className="font-mono text-[11px] tabular-nums text-zinc-200">
                {shortenSolanaAddress(wallet.address)}
              </span>
              {portfolio && (
                <span className="hidden font-mono text-[11px] tabular-nums text-zinc-400 sm:inline">
                  · {pricedSubtotal(portfolio, true)}
                </span>
              )}
              <ChevronDown
                className="h-3.5 w-3.5 shrink-0 text-zinc-500"
                aria-hidden="true"
              />
            </>
          ) : (
            <>
              <Wallet
                className="h-3.5 w-3.5 shrink-0 text-zinc-400"
                aria-hidden="true"
              />
              <span>{t("Kết nối ví", "Connect Wallet")}</span>
              <ChevronDown
                className="h-3.5 w-3.5 shrink-0 text-zinc-400"
                aria-hidden="true"
              />
            </>
          )}
        </button>
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Content
          ref={contentRef}
          side="bottom"
          align="end"
          sideOffset={8}
          collisionPadding={12}
          onOpenAutoFocus={(e) => e.preventDefault()}
          onEscapeKeyDown={() => {
            onOpenChange(false);
            triggerRef.current?.focus();
          }}
          className="z-[110] mt-1.5 w-[328px] max-w-[calc(100vw-24px)] overflow-hidden rounded-[var(--radius-panel)] border border-border bg-surface-2 shadow-2xl outline-none"
        >
          {/* Unified 2-Segment Global Mode Switcher Header */}
          <div className="flex items-center justify-between gap-2 border-b border-border bg-surface-1 px-3 py-2">
            <div
              role="tablist"
              aria-label={t("Chế độ tài khoản", "Account mode")}
              className="grid flex-1 grid-cols-2 gap-0.5 rounded-[var(--radius-control)] border border-border bg-surface-0 p-0.5 text-[11.5px]"
            >
              <button
                ref={demoTabRef}
                id={demoTabId}
                type="button"
                role="tab"
                data-testid="account-mode-demo"
                aria-selected={isDemo}
                aria-controls={demoPanelId}
                tabIndex={isDemo ? 0 : -1}
                onKeyDown={handleTabKeyDown}
                onClick={() => setTradingMode("demo")}
                className={`inline-flex h-6 items-center justify-center gap-1.5 rounded-[calc(var(--radius-control)-2px)] border px-2 transition-colors ${
                  isDemo
                    ? "border-zinc-600/90 bg-surface-2 font-semibold text-zinc-50"
                    : "border-transparent font-medium text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    isDemo ? "bg-up" : "bg-zinc-500"
                  }`}
                  aria-hidden="true"
                />
                <span>Demo</span>
              </button>

              <button
                ref={realTabRef}
                id={realTabId}
                type="button"
                role="tab"
                data-testid="account-mode-real"
                aria-selected={!isDemo}
                aria-controls={realPanelId}
                tabIndex={!isDemo ? 0 : -1}
                onKeyDown={handleTabKeyDown}
                onClick={() => setTradingMode("real")}
                className={`inline-flex h-6 items-center justify-center gap-1.5 rounded-[calc(var(--radius-control)-2px)] border px-2 transition-colors ${
                  !isDemo
                    ? "border-zinc-600/90 bg-surface-2 font-semibold text-zinc-50"
                    : "border-transparent font-medium text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {wallet?.mode === "watch" ? (
                  <Eye
                    className={`h-3 w-3 shrink-0 ${
                      !isDemo ? "text-zinc-200" : "text-zinc-400"
                    }`}
                    aria-hidden="true"
                  />
                ) : (
                  <Wallet
                    className={`h-3 w-3 shrink-0 ${
                      !isDemo && wallet?.mode === "connected"
                        ? "text-up"
                        : !isDemo
                          ? "text-zinc-200"
                          : "text-zinc-400"
                    }`}
                    aria-hidden="true"
                  />
                )}
                <span>{t("Ví Solana", "Wallet")}</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => onOpenChange(false)}
              aria-label={t("Đóng bảng tài khoản", "Close account menu")}
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-zinc-400 transition hover:bg-surface-3 hover:text-zinc-100"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          {/* Active Tab Body */}
          {isDemo ? (
            <div
              id={demoPanelId}
              role="tabpanel"
              aria-labelledby={demoTabId}
              className="daneon-scroll max-h-[min(70vh,510px)] overflow-y-auto p-3 text-xs"
            >
              {(demoReadOnly || paperWalletUnsaved) && (
                <p role="alert" data-testid="demo-unsaved" className="mb-2 text-amber-300">{unsavedWarning}</p>
              )}
              {/* Summary Row: Total Equity + PnL | Available USDC */}
              <div className="grid grid-cols-2 divide-x divide-border border-b border-border pb-2.5 font-mono text-[11px] tabular-nums">
                <div className="pr-2.5">
                  <div className="font-sans text-[11px] text-zinc-400">
                    {t("Tổng tài sản", "Total Equity")}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-baseline gap-1.5">
                    <span className="text-[13px] font-semibold text-zinc-50">
                      {equityLabel}
                    </span>
                    {hasVisiblePnl && (
                      <span
                        className={`rounded border px-1 py-0.2 text-[10px] font-semibold ${
                          stats.totalPnlUsd > 0
                            ? "border-up/30 bg-up/10 text-up"
                            : "border-down/30 bg-down/10 text-down"
                        }`}
                      >
                        {formatSignedUsd(stats.totalPnlUsd)}
                      </span>
                    )}
                  </div>
                </div>
                <div className="pl-2.5">
                  <div className="font-sans text-[11px] text-zinc-400">
                    {t("USDC khả dụng", "Available USDC")}
                  </div>
                  <div className="mt-0.5 text-[13px] font-semibold text-zinc-100">
                    {paperWallet.readOnly ? "—" : formatUsdClean(stats.usdcBalance)}
                  </div>
                </div>
              </div>

              {/* Held Demo Assets (USDC + Spot Positions, up to 5 rows, every row with real CoinIcon) */}
              {demoHoldings.length > 0 && (
                <div className="divide-y divide-border/70 border-b border-border py-0.5">
                  {demoHoldings.map((item) => (
                    <div
                      key={item.mint}
                      className="flex items-center justify-between gap-2 py-1.5 font-mono text-[11px] tabular-nums"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <CoinIcon
                          symbol={item.symbol}
                          mint={item.mint}
                          imageUrl={resolveMintImage(item.mint)}
                          size={20}
                        />
                        <span className="truncate font-sans text-xs font-semibold text-zinc-100">
                          {item.symbol}
                        </span>
                        <span className="truncate text-zinc-400">
                          · {formatCompactQty(item.amount)}
                        </span>
                      </div>
                      <span
                        className={`shrink-0 font-semibold ${
                          item.isDebt ? "text-down" : "text-zinc-100"
                        }`}
                      >
                        {item.isDebt
                          ? `-${formatUsdClean(Math.abs(item.valueUsd))}`
                          : formatUsdClean(item.valueUsd)}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {paperWallet.trades.length > 0 && (
                <div className="mt-2 text-[11px] text-zinc-400">
                  {t(
                    `${stats.positions.length} vị thế · ${paperWallet.trades.length} lệnh`,
                    `${stats.positions.length} ${stats.positions.length === 1 ? "position" : "positions"} · ${paperWallet.trades.length} ${paperWallet.trades.length === 1 ? "order" : "orders"}`
                  )}
                </div>
              )}

              {/* Footer Actions */}
              <div className="mt-3 flex items-center gap-1.5">
                {onOpenPortfolio && (
                  <button
                    type="button"
                    data-testid="topbar-open-portfolio-btn"
                    onClick={() => {
                      onOpenChange(false);
                      onOpenPortfolio();
                    }}
                    className="inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-[var(--radius-control)] bg-btn-primary px-2.5 text-xs font-semibold text-btn-primary-fg transition hover:bg-btn-primary-hover"
                  >
                    <PieChart className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t("Danh mục", "Portfolio")}</span>
                    <ArrowRight className="h-3 w-3" aria-hidden="true" />
                  </button>
                )}

                <button
                  type="button"
                  data-testid="topbar-demo-reset"
                  disabled={demoReadOnly}
                  onClick={async () => {
                    if (!await resetPaperWalletState(paperWallet)) {
                      toast.error(t("Chưa xác nhận được việc đặt lại ví Demo. Hãy tải lại để kiểm tra.", "Demo reset could not be confirmed. Reload to check the balance."));
                      return;
                    }
                    toast.success(
                      t("Đã đặt lại Demo về $1,000", "Demo reset to $1,000")
                    );
                  }}
                  className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2.5 text-[11.5px] font-medium text-zinc-300 transition hover:border-border-focus hover:bg-surface-3 hover:text-zinc-100 disabled:cursor-not-allowed disabled:opacity-50 ${
                    onOpenPortfolio ? "shrink-0" : "w-full"
                  }`}
                >
                  <RotateCcw className="h-3 w-3" aria-hidden="true" />
                  <span>{t("Đặt lại $1K", "Reset $1K")}</span>
                </button>
              </div>
            </div>
          ) : (
            <div
              id={realPanelId}
              role="tabpanel"
              aria-labelledby={realTabId}
              className="daneon-scroll max-h-[min(70vh,510px)] space-y-3 overflow-y-auto p-3 text-xs"
            >
              {/* Connected / Watched Wallet View */}
              {wallet && portfolio ? (
                <>
                  <section className="space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            data-testid={
                              wallet.mode === "watch"
                                ? "wallet-watch-only-badge"
                                : undefined
                            }
                            className="truncate text-[11px] font-medium text-zinc-400"
                          >
                            {wallet.mode === "connected"
                              ? wallet.walletName
                              : wallet.walletName &&
                                  wallet.walletName !== "Watch" &&
                                  wallet.walletName !== "Watch Address"
                                ? wallet.walletName
                                : t("Theo dõi", "Watch")}
                          </span>
                          <span className="text-zinc-600" aria-hidden="true">
                            ·
                          </span>
                          <button
                            type="button"
                            onClick={() => void handleCopyAddress()}
                            className="inline-flex items-center gap-1 font-mono text-[11px] text-zinc-200 hover:text-white"
                            title={wallet.address}
                            aria-label={t(
                              `Sao chép địa chỉ ${shortenSolanaAddress(wallet.address)}`,
                              `Copy address ${shortenSolanaAddress(wallet.address)}`
                            )}
                          >
                            <span>{shortenSolanaAddress(wallet.address)}</span>
                            {copiedAddr ? (
                              <Check
                                className="h-3 w-3 text-up"
                                aria-hidden="true"
                              />
                            ) : (
                              <Copy
                                className="h-3 w-3 text-zinc-400"
                                aria-hidden="true"
                              />
                            )}
                          </button>
                          <a
                            href={`https://solscan.io/account/${wallet.address}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-zinc-400 hover:text-zinc-100"
                            aria-label={t("Mở trên Solscan", "Open on Solscan")}
                          >
                            <ExternalLink className="h-3 w-3" aria-hidden="true" />
                          </a>
                        </div>

                        <div className="mt-1.5 flex flex-wrap items-center gap-2.5">
                          <span className="font-mono text-base font-bold tabular-nums text-zinc-50">
                            {pricedSubtotal(portfolio)}
                            {!!portfolio.unpricedCount && (
                              <span className="ml-2 font-sans text-[11px] font-normal text-amber-300">
                                {t(`${portfolio.unpricedCount} tài sản chưa có giá`, `${portfolio.unpricedCount} unpriced ${portfolio.unpricedCount === 1 ? "asset" : "assets"}`)}
                              </span>
                            )}
                          </span>
                          <span className="inline-flex items-center gap-1 font-mono text-[11px] tabular-nums text-zinc-400">
                            <CoinIcon
                              symbol="SOL"
                              mint={PORTFOLIO_SOL_MINT}
                              imageUrl={resolveMintImage(PORTFOLIO_SOL_MINT)}
                              size={16}
                            />
                            <span>
                              {portfolio.solBalance.toLocaleString("en-US", {
                                maximumFractionDigits: 3,
                              })}{" "}
                              SOL
                            </span>
                          </span>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => void handleDisconnect()}
                        title={t("Ngắt kết nối ví", "Disconnect wallet")}
                        className="inline-flex shrink-0 items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 py-1 text-[11px] text-zinc-300 transition hover:border-down/40 hover:bg-down/10 hover:text-red-200"
                      >
                        <LogOut className="h-3 w-3" aria-hidden="true" />
                        <span>{t("Ngắt", "Disconnect")}</span>
                      </button>
                    </div>

                    {/* Summary metadata line */}
                    <div className="flex flex-nowrap items-center gap-1.5 font-mono text-[11px] tabular-nums text-zinc-400">
                      <span className="shrink-0 whitespace-nowrap">
                        {portfolio.tokenCount} {t("token", "tokens")}
                      </span>
                      {portfolio.token2022Count > 0 && (
                        <span className="shrink-0 whitespace-nowrap text-amber-300">
                          · {portfolio.token2022Count} T22
                        </span>
                      )}
                      <span
                        title={portfolio.rpcSource}
                        className="ml-auto min-w-0 truncate text-right text-zinc-500"
                      >
                        {portfolio.rpcSource}
                      </span>
                    </div>

                    {/* Top 5 Holdings with real CoinIcons */}
                    {portfolio.holdings.length > 0 && (
                      <div className="divide-y divide-border/70 border-t border-border">
                        {portfolio.holdings.slice(0, 5).map((h) => (
                          <div
                            key={h.tokenProgram + h.mint}
                            className="flex items-center justify-between gap-2 py-1.5 font-mono text-[11px] tabular-nums"
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <CoinIcon
                                symbol={h.symbol}
                                mint={h.mint}
                                imageUrl={h.logoUrl ?? resolveMintImage(h.mint)}
                                size={20}
                              />
                              <span className="truncate font-sans text-xs font-semibold text-zinc-100">
                                {h.symbol}
                              </span>
                              {h.tokenProgram === "token-2022" && (
                                <span className="shrink-0 rounded border border-amber-400/35 bg-amber-400/10 px-1 py-0.2 font-sans text-[9.5px] font-semibold text-amber-300">
                                  T22
                                </span>
                              )}
                              <span className="truncate text-zinc-400">
                                · {formatHoldingAmount(h.amount)}
                              </span>
                            </div>
                            <span className="shrink-0 font-medium text-zinc-100">
                              {h.priceUsd > 0 ? formatUsdCompact(h.valueUsd) : "—"}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Primary & Secondary Actions */}
                    <div className="flex flex-col gap-1.5 pt-0.5">
                      {onOpenPortfolio && (
                        <button
                          type="button"
                          data-testid="wallet-open-portfolio-btn"
                          onClick={() => {
                            onOpenChange(false);
                            onOpenPortfolio();
                          }}
                          className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-[var(--radius-control)] bg-btn-primary px-3 text-xs font-semibold text-btn-primary-fg transition hover:bg-btn-primary-hover"
                        >
                          <PieChart className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{t("Mở Danh mục", "Open Portfolio")}</span>
                          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      )}

                      <button
                        type="button"
                        data-testid="wallet-surgery-live-btn"
                        onClick={handleSimulateClick}
                        className={`inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-[var(--radius-control)] px-3 text-xs transition ${
                          onOpenPortfolio
                            ? "border border-border bg-surface-1 font-medium text-zinc-200 hover:border-border-focus hover:bg-surface-3 hover:text-white"
                            : "bg-btn-primary font-semibold text-btn-primary-fg hover:bg-btn-primary-hover"
                        }`}
                      >
                        <span>
                          {t("Kiểm tra & tái cân bằng", "Review & Rebalance")}
                        </span>
                        <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </section>

                  {/* Loading / Error status when switching wallet */}
                  {loading && (
                    <div className="flex items-center gap-2 border-t border-border pt-2.5 text-[11px] text-zinc-300">
                      <Loader2
                        className="h-3.5 w-3.5 animate-spin text-zinc-300"
                        aria-hidden="true"
                      />
                      <span>
                        {t(
                          `Đang tải số dư (${String(coingeckoModeLabel) === "Offline snapshot" ? "Dữ liệu dự phòng" : coingeckoModeLabel})...`,
                          `Loading balances (${coingeckoModeLabel})...`
                        )}
                      </span>
                    </div>
                  )}

                  {errorMsg && (
                    <div
                      role="alert"
                      className="flex items-start gap-2 rounded-[var(--radius-control)] border border-down/35 bg-down/10 px-2.5 py-2 text-[11px] text-red-200"
                    >
                      <AlertCircle
                        className="mt-0.5 h-3.5 w-3.5 shrink-0 text-down"
                        aria-hidden="true"
                      />
                      <span>{errorMsg}</span>
                    </div>
                  )}

                  {/* Secondary Disclosure: Switch Wallet / Watch Another Address */}
                  <details className="daneon-disclosure group border-t border-border pt-2.5">
                    <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-[11px] font-medium text-zinc-400 transition select-none hover:text-zinc-200 [&::-webkit-details-marker]:hidden">
                      <span>
                        {t(
                          "Đổi ví / Theo dõi địa chỉ khác",
                          "Switch wallet / Watch another address"
                        )}
                      </span>
                      <ChevronDown
                        className="h-3.5 w-3.5 shrink-0 text-zinc-500 transition-transform group-open:rotate-180"
                        aria-hidden="true"
                      />
                    </summary>
                    <div className="mt-2.5">{walletConnectControls}</div>
                  </details>
                </>
              ) : (
                <>
                  {walletConnectControls}

                  {loading && (
                    <div className="flex items-center gap-2 border-t border-border pt-2.5 text-[11px] text-zinc-300">
                      <Loader2
                        className="h-3.5 w-3.5 animate-spin text-zinc-300"
                        aria-hidden="true"
                      />
                      <span>
                        {t(
                          `Đang tải số dư (${String(coingeckoModeLabel) === "Offline snapshot" ? "Dữ liệu dự phòng" : coingeckoModeLabel})...`,
                          `Loading balances (${coingeckoModeLabel})...`
                        )}
                      </span>
                    </div>
                  )}

                  {errorMsg && (
                    <div
                      role="alert"
                      className="flex items-start gap-2 rounded-[var(--radius-control)] border border-down/35 bg-down/10 px-2.5 py-2 text-[11px] text-red-200"
                    >
                      <AlertCircle
                        className="mt-0.5 h-3.5 w-3.5 shrink-0 text-down"
                        aria-hidden="true"
                      />
                      <span>{errorMsg}</span>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {!isDemo && !wallet && onOpenPortfolio && (
            <div className="border-t border-border bg-surface-1/70 px-3 py-2">
              <button
                type="button"
                data-testid="wallet-open-portfolio-btn"
                onClick={() => {
                  onOpenChange(false);
                  onOpenPortfolio();
                }}
                className="inline-flex h-7 w-full items-center justify-center gap-1.5 rounded-[var(--radius-control)] border border-border bg-surface-2 px-2.5 text-[11.5px] font-medium text-zinc-200 transition hover:border-border-focus hover:bg-surface-3 hover:text-white"
              >
                <PieChart
                  className="h-3.5 w-3.5 text-zinc-400"
                  aria-hidden="true"
                />
                <span>{t("Mở Danh mục", "Open Portfolio")}</span>
                <ArrowRight
                  className="h-3 w-3 text-zinc-400"
                  aria-hidden="true"
                />
              </button>
            </div>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
