"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  Loader2,
  LogOut,
  Search,
  Sparkles,
  Wallet,
  X,
} from "lucide-react";
import {
  DEMO_WATCH_WALLETS,
  buildWalletGenUiPrompt,
  detectInjectedSolanaWallets,
  isValidSolanaPubkey,
  shortenSolanaAddress,
  type DetectedSolanaWallet,
  type SolanaInjectedProvider,
  type SolanaWalletPortfolio,
} from "@/lib/solana-wallet-client";
import { formatTokenPrice, formatUsdCompact } from "@/lib/format";
import { useLanguage } from "@/lib/i18n";

export interface ConnectedWalletState {
  address: string;
  mode: "connected" | "watch";
  walletName: string;
  provider: SolanaInjectedProvider | null;
  portfolio: SolanaWalletPortfolio | null;
}

interface WalletConnectPopoverProps {
  wallet: ConnectedWalletState | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onWalletChange: (next: ConnectedWalletState | null) => void;
  onSimulateWallet: (prompt: string) => void;
  externalInspectAddress?: { address: string; seq: number } | null;
}

export function WalletConnectPopover({
  wallet,
  open,
  onOpenChange,
  onWalletChange,
  onSimulateWallet,
  externalInspectAddress,
}: WalletConnectPopoverProps) {
  const { locale, t } = useLanguage();
  const [detectedWallets, setDetectedWallets] = useState<DetectedSolanaWallet[]>([]);
  const [addressInput, setAddressInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedAddr, setCopiedAddr] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const lastExternalSeqRef = useRef(0);

  // Detect browser Solana wallets asynchronously on client when popover opens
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

  // Outside-click & Escape dismissal
  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (
        containerRef.current &&
        e.target instanceof Node &&
        !containerRef.current.contains(e.target)
      ) {
        onOpenChange(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onOpenChange(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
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
      if (!isValidSolanaPubkey(clean)) {
        setErrorMsg(
          locale === "vi"
            ? "Địa chỉ ví Solana (base58) không hợp lệ."
            : "Invalid Solana base58 public key."
        );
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
        onWalletChange({
          address: clean,
          mode: opts.mode,
          walletName: opts.walletName,
          provider: opts.provider,
          portfolio,
        });
      } catch (err) {
        setErrorMsg(
          err instanceof Error
            ? err.message
            : locale === "vi"
              ? "Không thể đọc số dư ví Solana Mainnet."
              : "Failed to fetch Solana wallet balances."
        );
      } finally {
        setLoading(false);
      }
    },
    [locale, onWalletChange]
  );

  // Allow clicking any Top-3 Whale address on the Whiteboard to open & inspect that wallet live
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

  const handleConnectBrowserWallet = async (detected: DetectedSolanaWallet) => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await detected.provider.connect();
      const pubkeyObj =
        (res && typeof res === "object" && "publicKey" in res ? res.publicKey : null) ??
        detected.provider.publicKey;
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
      setErrorMsg(
        err instanceof Error
          ? err.message
          : locale === "vi"
            ? `Đã hủy kết nối tới ${detected.name}.`
            : `Connection to ${detected.name} was rejected.`
      );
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
    if (!wallet?.portfolio) return;
    const prompt = buildWalletGenUiPrompt(wallet.portfolio);
    onOpenChange(false);
    onSimulateWallet(prompt);
  };

  const portfolio = wallet?.portfolio ?? null;

  return (
    <div ref={containerRef} className="relative shrink-0">
      {/* Top-Bar Wallet Pill */}
      <button
        type="button"
        onClick={() => onOpenChange(!open)}
        aria-expanded={open}
        aria-haspopup="dialog"
        className={`inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-[11px] font-medium transition ${
          wallet
            ? "border-emerald-400/30 bg-emerald-400/[0.08] text-emerald-200 hover:bg-emerald-400/15"
            : "border-white/[0.08] bg-white/[0.03] text-zinc-200 hover:border-sky-400/35 hover:bg-sky-400/10 hover:text-sky-200"
        }`}
      >
        {wallet ? (
          <>
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400" />
            <span className="font-mono text-[10px] tabular-nums">
              {shortenSolanaAddress(wallet.address)}
            </span>
            {portfolio && (
              <span className="hidden rounded bg-emerald-400/15 px-1 font-mono text-[10px] tabular-nums text-emerald-300 sm:inline">
                {formatUsdCompact(portfolio.totalValueUsd)}
              </span>
            )}
            <ChevronDown className="h-3 w-3 text-emerald-400/80" />
          </>
        ) : (
          <>
            <Wallet className="h-3 w-3 text-sky-400" />
            <span>{t("Kết nối ví", "Connect Wallet")}</span>
          </>
        )}
      </button>

      {/* Dark Matte Dropdown Popover */}
      {open && (
        <div
          role="dialog"
          aria-label={t(
            "Kết nối ví Solana và soi danh mục on-chain",
            "Solana Wallet Connect and Portfolio Inspector"
          )}
          className="absolute right-0 top-9 z-50 w-[348px] max-w-[calc(100vw-24px)] overflow-hidden rounded-xl border border-white/[0.1] bg-[#0e1017]/98 shadow-[0_20px_60px_rgba(0,0,0,0.8)] backdrop-blur-md"
        >
          {/* Popover Header */}
          <div className="flex items-center justify-between border-b border-white/[0.07] px-3.5 py-2.5">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-100">
              <Wallet className="h-3.5 w-3.5 text-sky-400" />
              <span>{t("Ví Solana Mainnet", "Solana Mainnet Wallet")}</span>
            </div>
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              aria-label={t("Đóng bảng ví", "Close wallet menu")}
              className="rounded p-0.5 text-zinc-500 transition hover:bg-white/[0.06] hover:text-zinc-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="daneon-scroll max-h-[75vh] space-y-3 overflow-y-auto p-3 text-xs">
            {/* Section 1: Browser Wallets (Phantom / Solflare / Backpack) */}
            <section>
              <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                {t("Ví trình duyệt", "Browser Wallet")}
              </div>
              {detectedWallets.length > 0 ? (
                <div className="grid grid-cols-2 gap-1.5">
                  {detectedWallets.map((w) => (
                    <button
                      key={w.id}
                      type="button"
                      disabled={loading}
                      onClick={() => void handleConnectBrowserWallet(w)}
                      className="flex items-center justify-between rounded-lg border border-white/[0.08] bg-[#131620] px-2.5 py-2 text-left text-[11px] font-medium text-zinc-200 transition hover:border-sky-400/40 hover:bg-sky-400/10 hover:text-white disabled:opacity-50"
                    >
                      <span className="truncate">{w.name}</span>
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-sky-400" />
                    </button>
                  ))}
                </div>
              ) : (
                <p className="rounded-lg border border-white/[0.05] bg-[#090a0f] px-2.5 py-2 text-[11px] text-zinc-500">
                  {t(
                    "Chưa phát hiện ví trình duyệt — dùng ô soi địa chỉ bên dưới.",
                    "No browser wallet detected — use Watch Address below."
                  )}
                </p>
              )}
            </section>

            {/* Section 2: Live Solana Mainnet Address Inspector */}
            <section>
              <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                {t("Soi địa chỉ ví Mainnet trực tiếp", "Live Mainnet Address Inspector")}
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void fetchWalletPortfolio(addressInput, {
                    mode: "watch",
                    walletName: t("Đang theo dõi", "Watch Address"),
                    provider: null,
                  });
                }}
                className="flex items-center gap-1.5"
              >
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-zinc-500" />
                  <input
                    type="text"
                    value={addressInput}
                    onChange={(e) => setAddressInput(e.target.value)}
                    placeholder={t("Dán địa chỉ ví Solana...", "Paste Solana pubkey...")}
                    aria-label={t("Địa chỉ ví Solana cần soi", "Solana public key to inspect")}
                    className="w-full rounded-lg border border-white/[0.08] bg-[#090a0f] py-1.5 pl-7 pr-2 font-mono text-[11px] text-zinc-100 placeholder:text-zinc-600 focus:border-sky-400/45 focus:outline-none"
                  />
                </div>
                <button
                  type="submit"
                  disabled={loading || addressInput.trim().length === 0}
                  className="shrink-0 rounded-lg bg-sky-400 px-2.5 py-1.5 text-[11px] font-semibold text-zinc-950 transition hover:bg-sky-300 disabled:bg-zinc-800 disabled:text-zinc-500"
                >
                  {t("Soi ví", "Inspect")}
                </button>
              </form>

              {/* 1-Click Real Mainnet Demo Watch Wallets */}
              <div className="mt-2 flex flex-wrap gap-1">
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
                    className="inline-flex items-center gap-1 rounded-md border border-white/[0.07] bg-white/[0.03] px-2 py-1 text-[10px] text-zinc-300 transition hover:border-sky-400/35 hover:bg-sky-400/10 hover:text-sky-200 disabled:opacity-50"
                  >
                    <span className="font-medium">{demo.label}</span>
                    <span className="rounded bg-white/[0.06] px-1 font-mono text-[9px] text-zinc-400">
                      {demo.tag}
                    </span>
                  </button>
                ))}
              </div>
            </section>

            {/* Loading / Error State */}
            {loading && (
              <div className="flex items-center gap-2 rounded-lg border border-sky-400/20 bg-sky-400/[0.06] px-3 py-2 text-[11px] text-sky-200">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
                <span>
                  {t(
                    "Đang đọc Solana Mainnet RPC & giá CoinGecko Pro...",
                    "Reading Solana Mainnet RPC + CoinGecko Pro prices..."
                  )}
                </span>
              </div>
            )}

            {errorMsg && (
              <div className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-2 text-[11px] text-rose-300">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                <span>{errorMsg}</span>
              </div>
            )}

            {/* Section 3: Live Holdings Preview */}
            {wallet && portfolio && (
              <section className="space-y-2.5 rounded-xl border border-white/[0.07] bg-[#090a0f] p-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="rounded bg-emerald-400/15 px-1.5 py-0.5 font-mono text-[9px] font-medium uppercase text-emerald-300">
                        {wallet.mode === "connected"
                          ? wallet.walletName
                          : t("Đang theo dõi", "Watch")}
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleCopyAddress()}
                        className="inline-flex items-center gap-1 font-mono text-[10px] text-zinc-400 hover:text-zinc-200"
                        title={wallet.address}
                      >
                        {shortenSolanaAddress(wallet.address)}
                        {copiedAddr ? (
                          <Check className="h-2.5 w-2.5 text-emerald-400" />
                        ) : (
                          <Copy className="h-2.5 w-2.5" />
                        )}
                      </button>
                      <a
                        href={`https://solscan.io/account/${wallet.address}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-zinc-500 hover:text-sky-300"
                        aria-label={t("Mở trên Solscan", "Open on Solscan")}
                      >
                        <ExternalLink className="h-2.5 w-2.5" />
                      </a>
                    </div>

                    <div className="mt-1 flex items-baseline gap-2">
                      <span className="font-mono text-base font-bold tabular-nums text-white">
                        {formatUsdCompact(portfolio.totalValueUsd)}
                      </span>
                      <span className="font-mono text-[10px] tabular-nums text-zinc-400">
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
                    className="inline-flex items-center gap-1 rounded-md border border-white/[0.08] bg-white/[0.03] px-2 py-1 text-[10px] text-zinc-400 transition hover:border-rose-400/35 hover:bg-rose-500/10 hover:text-rose-300"
                  >
                    <LogOut className="h-3 w-3" />
                    {t("Ngắt kết nối", "Disconnect")}
                  </button>
                </div>

                {/* Summary Badges */}
                <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] tabular-nums">
                  <span className="rounded bg-white/[0.05] px-1.5 py-0.5 text-zinc-300">
                    {portfolio.tokenCount} {t("token", "tokens")}
                  </span>
                  {portfolio.token2022Count > 0 && (
                    <span className="rounded border border-amber-400/25 bg-amber-400/10 px-1.5 py-0.5 text-amber-300">
                      {portfolio.token2022Count} Token-2022
                    </span>
                  )}
                  <span className="ml-auto text-[9px] text-zinc-600">
                    {portfolio.rpcSource}
                  </span>
                </div>

                {/* Top 5 Holdings */}
                {portfolio.holdings.length > 0 && (
                  <div className="space-y-1 border-t border-white/[0.06] pt-2">
                    {portfolio.holdings.slice(0, 5).map((h) => (
                      <div
                        key={h.mint}
                        className="flex items-center justify-between rounded-md bg-white/[0.025] px-2 py-1 font-mono text-[10px] tabular-nums"
                      >
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="font-semibold text-zinc-100">{h.symbol}</span>
                          {h.tokenProgram === "token-2022" && (
                            <span className="rounded bg-amber-400/15 px-1 text-[8px] text-amber-300">
                              T22
                            </span>
                          )}
                          <span className="truncate text-zinc-500">
                            {h.amount.toLocaleString("en-US", {
                              maximumFractionDigits: h.amount >= 100 ? 1 : 4,
                            })}
                          </span>
                        </div>
                        <div className="shrink-0 text-right">
                          <span className="font-medium text-zinc-200">
                            {formatUsdCompact(h.valueUsd)}
                          </span>
                          {h.priceUsd > 0 && (
                            <span className="ml-1.5 text-[9px] text-zinc-500">
                              @{formatTokenPrice(h.priceUsd)}
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Glowing AI Micro-App Simulation CTA */}
                <button
                  type="button"
                  onClick={handleSimulateClick}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-violet-400/40 bg-gradient-to-r from-violet-500/25 via-sky-500/25 to-violet-500/25 px-3 py-2 text-[11px] font-semibold text-white shadow-[0_0_20px_rgba(139,92,246,0.2)] transition hover:border-violet-400/65 hover:from-violet-500/35 hover:to-sky-500/35"
                >
                  <Sparkles className="h-3.5 w-3.5 text-violet-300" />
                  <span>
                    {t(
                      "Mô phỏng danh mục ví bằng AI Micro-App",
                      "Simulate Holdings in AI Micro-App"
                    )}
                  </span>
                </button>
              </section>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
