"use client";

import { useCallback, useEffect, useRef, useState } from "react";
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
  Search,
  Wallet,
  X,
} from "lucide-react";
import { toast } from "sonner";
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
import { formatUsdCompact } from "@/lib/format";
import { useLanguage } from "@/lib/i18n";
import { useWorkbenchStore } from "@/store/workbenchStore";

export interface ConnectedWalletState {
  address: string;
  mode: "connected" | "watch";
  walletName: string;
  provider: SolanaInjectedProvider | null;
  portfolio: SolanaWalletPortfolio | null;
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

interface WalletConnectPopoverProps {
  wallet: ConnectedWalletState | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onWalletChange: (next: ConnectedWalletState | null) => void;
  onSimulateWallet: (prompt: string) => void;
  onOpenPortfolio?: () => void;
  externalInspectAddress?: { address: string; seq: number } | null;
}

export function WalletConnectPopover({
  wallet,
  open,
  onOpenChange,
  onWalletChange,
  onSimulateWallet,
  onOpenPortfolio,
  externalInspectAddress,
}: WalletConnectPopoverProps) {
  const { locale, t } = useLanguage();
  const coingeckoModeLabel = useWorkbenchStore((s) => s.coingeckoModeLabel);
  const walletRefreshSeq = useWorkbenchStore((s) => s.walletRefreshSeq);
  const [detectedWallets, setDetectedWallets] = useState<DetectedSolanaWallet[]>([]);
  const [addressInput, setAddressInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedAddr, setCopiedAddr] = useState(false);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const lastExternalSeqRef = useRef(0);
  const lastRefreshSeqRef = useRef(walletRefreshSeq);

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

  const fetchWalletPortfolio = useCallback(
    async (
      address: string,
      opts: {
        mode: "connected" | "watch";
        walletName: string;
        provider: SolanaInjectedProvider | null;
      }
    ) => {
      const clean = address.trim();
      const isSolDomain = isValidSolDomain(clean);
      if (!isValidSolanaPubkey(clean) && !isSolDomain) {
        const msg =
          locale === "vi"
            ? "Địa chỉ ví Solana (base58) hoặc tên miền .sol không hợp lệ."
            : "Invalid Solana base58 public key or .sol domain.";
        setErrorMsg(msg);
        toast.error(msg);
        return;
      }

      setLoading(true);
      setErrorMsg(null);
      try {
        const res = await fetch(
          `/api/solana-wallet?address=${encodeURIComponent(clean)}`
        );
        const data = await res.json();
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
        const resolvedAddress =
          portfolio.address && isValidSolanaPubkey(portfolio.address)
            ? portfolio.address
            : clean;
        const displayName = isSolDomain ? clean.toLowerCase() : opts.walletName;
        onWalletChange({
          address: resolvedAddress,
          mode: opts.mode,
          walletName: displayName,
          provider: opts.provider,
          portfolio,
        });
        toast.success(
          locale === "vi"
            ? `Đã tải ví ${isSolDomain ? clean.toLowerCase() : shortenSolanaAddress(resolvedAddress)} (${formatUsdCompact(portfolio.totalValueUsd)})`
            : `Loaded wallet ${isSolDomain ? clean.toLowerCase() : shortenSolanaAddress(resolvedAddress)} (${formatUsdCompact(portfolio.totalValueUsd)})`
        );
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : locale === "vi"
              ? "Không thể đọc số dư ví Solana Mainnet."
              : "Failed to fetch Solana wallet balances.";
        setErrorMsg(msg);
        toast.error(msg);
      } finally {
        setLoading(false);
      }
    },
    [locale, onWalletChange]
  );

  // Allow clicking any Top-3 Whale address on a panel to open & inspect that wallet live
  useEffect(() => {
    if (!externalInspectAddress) return;
    if (externalInspectAddress.seq === lastExternalSeqRef.current) return;
    const addr = externalInspectAddress.address.trim();
    if (!addr) return;
    lastExternalSeqRef.current = externalInspectAddress.seq;

    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled) return;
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
  }, [externalInspectAddress, onOpenChange, fetchWalletPortfolio]);

  // Auto-refresh live wallet balances after a confirmed on-chain swap
  useEffect(() => {
    if (walletRefreshSeq === lastRefreshSeqRef.current) return;
    lastRefreshSeqRef.current = walletRefreshSeq;
    if (!wallet?.address) return;

    let cancelled = false;
    fetch(`/api/solana-wallet?address=${encodeURIComponent(wallet.address)}`)
      .then(async (res) => {
        if (!res.ok) return null;
        return (await res.json()) as SolanaWalletPortfolio;
      })
      .then((fresh) => {
        if (!cancelled && fresh) {
          onWalletChange({
            ...wallet,
            portfolio: fresh,
          });
        }
      })
      .catch(() => {
        // Silent background balance refresh failure
      });
    return () => {
      cancelled = true;
    };
  }, [walletRefreshSeq, wallet, onWalletChange]);

  const handleConnectBrowserWallet = async (detected: DetectedSolanaWallet) => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await detected.provider.connect();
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
    try {
      if (wallet?.mode === "connected" && wallet.provider?.disconnect) {
        await wallet.provider.disconnect();
      }
    } catch {
      // Ignore provider disconnect errors
    }
    onWalletChange(null);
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

  const portfolio = wallet?.portfolio ?? null;

  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger asChild>
        <button
          ref={triggerRef}
          type="button"
          aria-expanded={open}
          aria-haspopup="dialog"
          data-wallet-mode={wallet?.mode ?? "none"}
          title={
            wallet?.mode === "watch"
              ? t(
                  "Ví theo dõi (chỉ xem) · Giao dịch thực thi trên Demo",
                  "Watch-only wallet · Trades execute on Demo"
                )
              : wallet?.mode === "connected"
                ? t("Ví Solana đã kết nối", "Connected Solana wallet")
                : t("Kết nối ví Solana hoặc theo dõi địa chỉ", "Connect a Solana wallet or watch an address")
          }
          className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-[var(--radius-control)] border px-2 text-[11.5px] font-medium transition ${
            wallet?.mode === "connected"
              ? "border-zinc-700 bg-surface-2 text-zinc-100 hover:border-border-focus hover:bg-surface-3"
              : wallet?.mode === "watch"
                ? "border-border bg-surface-0 text-zinc-400 hover:border-border-focus hover:bg-surface-2 hover:text-zinc-200"
                : "border-border bg-surface-2 text-zinc-200 hover:border-border-focus hover:bg-surface-3 hover:text-white"
          }`}
        >
          {wallet ? (
            wallet.mode === "watch" ? (
              <>
                <Eye className="h-3.5 w-3.5 shrink-0 text-zinc-400" aria-hidden="true" />
                <span className="font-mono text-[11px] tabular-nums text-zinc-300">
                  {shortenSolanaAddress(wallet.address)}
                </span>
                {portfolio && (
                  <span className="hidden font-mono text-[11px] tabular-nums text-zinc-400 sm:inline">
                    · {formatHeaderUsdCompact(portfolio.totalValueUsd)}
                  </span>
                )}
                <ChevronDown className="h-3.5 w-3.5 text-zinc-500" aria-hidden="true" />
              </>
            ) : (
              <>
                <Wallet className="h-3.5 w-3.5 shrink-0 text-up" aria-hidden="true" />
                <span className="font-mono text-[11px] tabular-nums">
                  {shortenSolanaAddress(wallet.address)}
                </span>
                {portfolio && (
                  <span className="hidden font-mono text-[11px] tabular-nums text-zinc-400 sm:inline">
                    · {formatHeaderUsdCompact(portfolio.totalValueUsd)}
                  </span>
                )}
                <ChevronDown className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
              </>
            )
          ) : (
            <>
              <Wallet className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
              <span>{t("Kết nối ví", "Connect Wallet")}</span>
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
          onEscapeKeyDown={() => {
            onOpenChange(false);
            triggerRef.current?.focus();
          }}
          className="z-[110] mt-1.5 w-[348px] max-w-[calc(100vw-24px)] overflow-hidden rounded-[var(--radius-panel)] border border-border bg-surface-2 shadow-2xl outline-none"
        >
          {/* Header */}
          <div className="flex items-center justify-between border-b border-border bg-surface-1 px-3.5 py-2.5">
            <div className="flex min-w-0 items-center gap-2 text-xs font-semibold text-zinc-100">
              {wallet?.mode === "watch" ? (
                <Eye className="h-3.5 w-3.5 shrink-0 text-zinc-400" aria-hidden="true" />
              ) : (
                <Wallet className="h-3.5 w-3.5 shrink-0 text-zinc-400" aria-hidden="true" />
              )}
              <span className="truncate">
                {wallet?.mode === "watch"
                  ? t("Ví theo dõi", "Watched Wallet")
                  : t("Kết nối ví", "Connect Wallet")}
              </span>
              {wallet?.mode === "watch" && (
                <span
                  data-testid="wallet-watch-only-badge"
                  className="shrink-0 rounded-[3px] border border-zinc-600/80 bg-surface-2 px-1.5 py-0.5 text-[10px] font-medium text-zinc-300"
                >
                  {t("Theo dõi", "Watch-only")}
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              aria-label={t("Đóng bảng ví", "Close wallet menu")}
              className="inline-flex h-6 w-6 items-center justify-center rounded-[var(--radius-control)] text-zinc-400 transition hover:bg-surface-3 hover:text-zinc-100"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          <div className="daneon-scroll max-h-[min(70vh,510px)] space-y-3 overflow-y-auto p-3 text-xs">
            {/* Section 1: Solana Wallets */}
            <section>
              <div className="mb-1.5 text-[11px] font-medium text-zinc-400">
                {t("Ví Solana", "Solana Wallets")}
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
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-up" aria-hidden="true" />
                    </button>
                  ))}
                </div>
              ) : (
                <p className="text-[11.5px] text-zinc-400">
                  {t("Chưa cài Phantom / Solflare", "Phantom / Solflare not installed")}
                </p>
              )}
            </section>

            {/* Section 2: Watch Address */}
            <section className="border-t border-border pt-3">
              <div className="mb-1.5 text-[11px] font-medium text-zinc-400">
                {t("Theo dõi ví", "Watch address")}
              </div>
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
                    type="text"
                    value={addressInput}
                    onChange={(e) => setAddressInput(e.target.value)}
                    placeholder={t(
                      "Địa chỉ Solana hoặc .sol",
                      "Solana address or .sol"
                    )}
                    aria-label={t(
                      "Địa chỉ ví Solana hoặc tên miền .sol",
                      "Solana address or .sol domain"
                    )}
                    className="w-full rounded-[var(--radius-control)] border border-border bg-surface-1 py-1.5 pl-8 pr-2 font-mono text-[11px] text-zinc-100 placeholder:text-zinc-500 focus:border-border-focus focus:outline-none"
                  />
                </div>
                <button
                  type="submit"
                  disabled={loading || addressInput.trim().length === 0}
                  className="h-8 shrink-0 rounded-[var(--radius-control)] bg-[#f4f4f5] px-3 text-xs font-semibold text-[#09090b] transition hover:bg-[#ffffff] disabled:bg-surface-3 disabled:text-zinc-500"
                >
                  {t("Xem", "Watch")}
                </button>
              </form>

              {/* Quick sample addresses (flat hairline list) */}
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

            {/* Loading / Error State */}
            {loading && (
              <div className="flex items-center gap-2 border-t border-border pt-2.5 text-[11px] text-zinc-300">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-zinc-300" aria-hidden="true" />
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
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-down" aria-hidden="true" />
                <span>{errorMsg}</span>
              </div>
            )}

            {/* Section 3: Holdings Preview */}
            {wallet && portfolio && (
              <section className="space-y-2.5 border-t border-border pt-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[11px] font-medium text-zinc-400">
                        {wallet.mode === "connected"
                          ? wallet.walletName
                          : t("Theo dõi", "Watch")}
                      </span>
                      <span className="text-zinc-600" aria-hidden="true">·</span>
                      <button
                        type="button"
                        onClick={() => void handleCopyAddress()}
                        className="inline-flex items-center gap-1 font-mono text-[11px] text-zinc-200 hover:text-white"
                        title={wallet.address}
                      >
                        {shortenSolanaAddress(wallet.address)}
                        {copiedAddr ? (
                          <Check className="h-3 w-3 text-up" aria-hidden="true" />
                        ) : (
                          <Copy className="h-3 w-3 text-zinc-400" aria-hidden="true" />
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

                    <div className="mt-1 flex items-baseline gap-2">
                      <span className="font-mono text-base font-bold tabular-nums text-white">
                        {formatUsdCompact(portfolio.totalValueUsd)}
                      </span>
                      <span className="font-mono text-[11px] tabular-nums text-zinc-400">
                        {portfolio.solBalance.toLocaleString("en-US", {
                          maximumFractionDigits: 3,
                        })}{" "}
                        SOL
                      </span>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => void handleDisconnect()}
                    title={t("Ngắt kết nối ví", "Disconnect wallet")}
                    className="inline-flex items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 py-1 text-[11px] text-zinc-300 transition hover:border-down/40 hover:bg-down/10 hover:text-red-200"
                  >
                    <LogOut className="h-3 w-3" aria-hidden="true" />
                    <span>{t("Ngắt", "Disconnect")}</span>
                  </button>
                </div>

                {/* Summary metadata line */}
                <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums text-zinc-400">
                  <span>
                    {portfolio.tokenCount} {t("token", "tokens")}
                  </span>
                  {portfolio.token2022Count > 0 && (
                    <span className="text-amber-300">
                      · {portfolio.token2022Count} Token-2022
                    </span>
                  )}
                  <span className="ml-auto truncate text-zinc-500">
                    {portfolio.rpcSource}
                  </span>
                </div>

                {/* Top 5 Holdings (flat hairline rows) */}
                {portfolio.holdings.length > 0 && (
                  <div className="divide-y divide-border/70 border-t border-border">
                    {portfolio.holdings.slice(0, 5).map((h) => (
                      <div
                        key={h.mint}
                        className="flex items-center justify-between py-1.5 font-mono text-[11px] tabular-nums"
                      >
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="font-semibold text-zinc-100">{h.symbol}</span>
                          {h.tokenProgram === "token-2022" && (
                            <span className="text-[10.5px] text-amber-300">
                              T22
                            </span>
                          )}
                          <span className="truncate text-zinc-400">
                            · {formatHoldingAmount(h.amount)}
                          </span>
                        </div>
                        <div className="shrink-0 text-right">
                          <span className="font-medium text-zinc-100">
                            {formatUsdCompact(h.valueUsd)}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <div className="flex flex-col gap-1.5 pt-0.5">
                  {onOpenPortfolio && (
                    <button
                      type="button"
                      data-testid="wallet-open-portfolio-btn"
                      onClick={() => {
                        onOpenChange(false);
                        onOpenPortfolio();
                      }}
                      className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-[var(--radius-control)] bg-[#f4f4f5] px-3 text-xs font-semibold text-[#09090b] transition hover:bg-[#ffffff]"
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
                        : "bg-[#f4f4f5] font-semibold text-[#09090b] hover:bg-[#ffffff]"
                    }`}
                  >
                    <span>{t("Kiểm tra & tái cân bằng", "Review & Rebalance")}</span>
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </section>
            )}
          </div>

          {!wallet && onOpenPortfolio && (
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
                <PieChart className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
                <span>{t("Mở Danh mục", "Open Portfolio")}</span>
                <ArrowRight className="h-3 w-3 text-zinc-400" aria-hidden="true" />
              </button>
            </div>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
