import { PublicKey } from "@solana/web3.js";
import type { PaperWalletState } from "@/lib/paper-wallet";
import type { SolanaPool } from "@/lib/types";

export interface SolanaWalletHolding {
  mint: string;
  symbol: string;
  name: string;
  logoUrl?: string | null;
  amount: number;
  decimals: number;
  priceUsd: number;
  valueUsd: number;
  tokenProgram: "native-sol" | "spl-token" | "token-2022";
}

export interface SolanaWalletDefiPosition {
  id: string;
  protocol: "kamino" | "orca" | "raydium" | "meteora" | "jito";
  protocolLabel: string;
  kind: "lending-deposit" | "lending-borrow" | "clmm-lp" | "liquid-staking";
  label: string;
  mint?: string;
  positionAddress?: string;
  poolAddress?: string;
  amountUi?: number;
  symbol: string;
  valueUsd: number;
  metaText?: string;
  solscanUrl: string;
}

export interface SolanaWalletPortfolio {
  address: string;
  solBalance: number;
  solPriceUsd: number;
  totalValueUsd: number;
  tokenCount: number;
  token2022Count: number;
  holdings: SolanaWalletHolding[];
  defiPositions?: SolanaWalletDefiPosition[];
  rpcSource: string;
  fetchedAt: string;
}

export interface SolanaInjectedProvider {
  isPhantom?: boolean;
  isSolflare?: boolean;
  isBackpack?: boolean;
  publicKey?: { toBase58(): string } | null;
  connect: (opts?: {
    onlyIfTrusted?: boolean;
  }) => Promise<{ publicKey?: { toBase58(): string } } | void>;
  disconnect?: () => Promise<void>;
  signAndSendTransaction?: (
    tx: unknown
  ) => Promise<{ signature: string } | string>;
}

export interface DetectedSolanaWallet {
  id: "phantom" | "solflare" | "backpack" | "injected";
  name: string;
  provider: SolanaInjectedProvider;
}

export const DEMO_WATCH_WALLETS: ReadonlyArray<{
  label: string;
  tag: string;
  address: string;
}> = [
  {
    label: "toly.sol · Co-Founder",
    tag: "SOL · BONK · T22",
    address: "86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY",
  },
  {
    label: "Binance Solana Vault",
    tag: "SOL · JUP · WIF · BONK",
    address: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM",
  },
];

export const KNOWN_SOL_DOMAINS: Readonly<Record<string, string>> = {
  "toly.sol": "86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY",
};

const BASE58_PUBKEY_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SOL_DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.sol$/i;

export function isValidSolanaPubkey(addr: string): boolean {
  if (typeof addr !== "string") return false;
  const trimmed = addr.trim();
  if (!BASE58_PUBKEY_RE.test(trimmed)) return false;
  try {
    return new PublicKey(trimmed).toBase58() === trimmed;
  } catch {
    return false;
  }
}

export function isValidSolDomain(domain: string): boolean {
  if (typeof domain !== "string") return false;
  return SOL_DOMAIN_RE.test(domain.trim());
}

export function shortenSolanaAddress(addr: string): string {
  const clean = addr.trim();
  if (clean.length <= 10) return clean;
  return `${clean.slice(0, 4)}…${clean.slice(-4)}`;
}

interface SolanaWindowGlobals {
  phantom?: { solana?: SolanaInjectedProvider };
  solflare?: SolanaInjectedProvider;
  backpack?: SolanaInjectedProvider | { solana?: SolanaInjectedProvider };
  solana?: SolanaInjectedProvider;
}

function isProvider(candidate: unknown): candidate is SolanaInjectedProvider {
  return (
    typeof candidate === "object" &&
    candidate !== null &&
    typeof (candidate as SolanaInjectedProvider).connect === "function"
  );
}

export function detectInjectedSolanaWallets(): DetectedSolanaWallet[] {
  if (typeof window === "undefined") return [];
  const win = window as unknown as SolanaWindowGlobals;
  const detected: DetectedSolanaWallet[] = [];
  const seen = new Set<SolanaInjectedProvider>();

  const pushUnique = (
    id: DetectedSolanaWallet["id"],
    name: string,
    provider: unknown
  ) => {
    if (!isProvider(provider) || seen.has(provider)) return;
    seen.add(provider);
    detected.push({ id, name, provider });
  };

  if (isProvider(win.phantom?.solana)) {
    pushUnique("phantom", "Phantom", win.phantom.solana);
  } else if (isProvider(win.solana) && win.solana.isPhantom) {
    pushUnique("phantom", "Phantom", win.solana);
  }

  if (isProvider(win.solflare)) {
    pushUnique("solflare", "Solflare", win.solflare);
  } else if (isProvider(win.solana) && win.solana.isSolflare) {
    pushUnique("solflare", "Solflare", win.solana);
  }

  const backpackProvider =
    win.backpack && "solana" in win.backpack
      ? win.backpack.solana
      : win.backpack;
  if (isProvider(backpackProvider)) {
    pushUnique("backpack", "Backpack", backpackProvider);
  } else if (isProvider(win.solana) && win.solana.isBackpack) {
    pushUnique("backpack", "Backpack", win.solana);
  }

  if (isProvider(win.solana) && !seen.has(win.solana)) {
    pushUnique("injected", "Solana Wallet", win.solana);
  }

  return detected;
}

export function formatHoldingAmount(amount: number): string {
  if (amount >= 1_000_000_000_000) {
    return `${(amount / 1_000_000_000_000).toLocaleString("en-US", {
      maximumFractionDigits: 2,
    })}T`;
  }
  if (amount >= 1_000_000_000) {
    return `${(amount / 1_000_000_000).toLocaleString("en-US", {
      maximumFractionDigits: 2,
    })}B`;
  }
  if (amount >= 1_000_000) {
    return `${(amount / 1_000_000).toLocaleString("en-US", {
      maximumFractionDigits: 2,
    })}M`;
  }
  if (amount >= 1_000) {
    return `${(amount / 1_000).toLocaleString("en-US", {
      maximumFractionDigits: 2,
    })}K`;
  }
  return amount.toLocaleString("en-US", {
    maximumFractionDigits: amount >= 1 ? 2 : 4,
  });
}

export function buildWalletGenUiPrompt(
  portfolio: SolanaWalletPortfolio,
  locale: "vi" | "en" = "vi",
): string {
  const shortAddr = shortenSolanaAddress(portfolio.address);
  const topValued = portfolio.holdings
    .filter((h) => h.valueUsd > 0)
    .slice(0, 4);

  const holdingsText =
    topValued.length > 0
      ? topValued
          .map(
            (h) =>
              `${formatHoldingAmount(h.amount)} ${h.symbol} ($${Math.round(
                h.valueUsd
              ).toLocaleString("en-US")})`
          )
          .join(", ")
      : `${formatHoldingAmount(portfolio.solBalance)} SOL`;

  const totalUsdText = `$${Math.round(portfolio.totalValueUsd).toLocaleString(
    "en-US"
  )}`;

  if (locale === "en") {
    const t22NoteEn =
      portfolio.token2022Count > 0
        ? ` (${portfolio.token2022Count} Token-2022 account${portfolio.token2022Count === 1 ? "" : "s"})`
        : "";
    return `Analyze Solana wallet portfolio ${shortAddr} with total value ${totalUsdText}${t22NoteEn} holding: ${holdingsText}. Simulate SOL crash stress-tests (-50% to +80%), CLMM LP fee yield + USDC/PAXG Gold hedge allocation, scenario PnL matrix, and drawdown chart.`;
  }

  const t22Note =
    portfolio.token2022Count > 0
      ? ` (có ${portfolio.token2022Count} tài khoản Token-2022)`
      : "";

  return `Phân tích danh mục ví Solana ${shortAddr} tổng giá trị ${totalUsdText}${t22Note} gồm: ${holdingsText}. Mô phỏng Stress-Test sập giá SOL (-50% đến +80%), tính lợi nhuận rải LP + tỷ trọng phòng vệ USDC/Vàng PAXG, ma trận kịch bản lãi/lỗ (USD & VND) và biểu đồ drawdown.`;
}

export function buildWalletSurgeryPrompt(
  address: string,
  label: string,
  locale: "vi" | "en" = "vi",
): string {
  const cleanAddr = address.trim();
  const displayLabel = label.trim() || shortenSolanaAddress(cleanAddr);
  if (locale === "en") {
    return `Audit & rebalance wallet ${displayLabel} (${cleanAddr}): check Token-2022 bytecode flags, live Jupiter exit slippage, and simulate Before → After rebalance with PAXG Gold + USDC.`;
  }
  return `Kiểm toán & tái cân bằng ví ${displayLabel} (${cleanAddr}): kiểm tra Token-2022, trượt giá thoát lệnh Jupiter và mô phỏng tái cân bằng Trước → Sau với Vàng PAXG + USDC.`;
}

export function buildDemoWalletPortfolioSnapshot(
  paperWallet: PaperWalletState,
  pools: SolanaPool[],
  livePricesByMint?: Record<string, number>,
): SolanaWalletPortfolio {
  const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const SOL_MINT = "So11111111111111111111111111111111111111112";
  const priceByMint = new Map<string, number>();
  for (const p of pools) {
    if (p.baseMint && p.priceUsd > 0 && !priceByMint.has(p.baseMint)) {
      priceByMint.set(p.baseMint, p.priceUsd);
    }
  }
  if (livePricesByMint) {
    for (const [mint, price] of Object.entries(livePricesByMint)) {
      if (mint && Number.isFinite(price) && price > 0) {
        priceByMint.set(mint, price);
      }
    }
  }

  const holdings: SolanaWalletHolding[] = [];
  let solBalance = 0;
  const solPriceUsd = priceByMint.get(SOL_MINT) ?? 0;

  if (paperWallet.usdcBalance > 0.01) {
    holdings.push({
      mint: USDC_MINT,
      symbol: "USDC",
      name: "USD Coin",
      decimals: 6,
      amount: Number(paperWallet.usdcBalance.toFixed(4)),
      priceUsd: 1,
      valueUsd: Number(paperWallet.usdcBalance.toFixed(2)),
      tokenProgram: "spl-token",
    });
  }

  let defiAssetsUsd = 0;
  let defiDebtUsd = 0;

  for (const pos of Object.values(paperWallet.positions)) {
    if (!pos || pos.amount <= 1e-8) continue;
    const rawLivePrice =
      priceByMint.get(pos.mint) ?? pos.lastPriceUsd ?? pos.avgEntryPriceUsd;
    const livePrice = Number.isFinite(rawLivePrice) ? rawLivePrice : 0;

    if (typeof pos.mint === "string" && pos.mint.startsWith("defi:")) {
      if (pos.mint.startsWith("defi:kamino-debt:") || livePrice < 0) {
        const absDebtUsd = Math.abs(pos.amount * livePrice);
        if (absDebtUsd > 0.01) {
          defiDebtUsd += absDebtUsd;
        }
      } else {
        const assetUsd = pos.amount * livePrice;
        if (assetUsd > 0.01) {
          defiAssetsUsd += assetUsd;
        }
      }
      continue;
    }

    const valueUsd = Number((pos.amount * livePrice).toFixed(2));
    if (valueUsd <= 0.01) continue;
    if (pos.mint === SOL_MINT) solBalance = pos.amount;
    holdings.push({
      mint: pos.mint,
      symbol: pos.symbol,
      name: pos.symbol,
      decimals: pos.decimals || 6,
      amount: Number(pos.amount.toFixed(6)),
      priceUsd: livePrice,
      valueUsd,
      tokenProgram: pos.mint === SOL_MINT ? "native-sol" : "spl-token",
    });
  }

  holdings.sort((a, b) => b.valueUsd - a.valueUsd);
  const holdingsUsd = holdings.reduce((acc, h) => acc + h.valueUsd, 0);
  const totalValueUsd = Number(
    Math.max(0, holdingsUsd + defiAssetsUsd - defiDebtUsd).toFixed(2),
  );

  return {
    address: "DemoWallet1111111111111111111111111111111111",
    rpcSource: "demo-paper-wallet",
    fetchedAt: new Date().toISOString(),
    solBalance,
    solPriceUsd,
    totalValueUsd,
    tokenCount: holdings.length,
    token2022Count: 0,
    holdings,
  };
}
