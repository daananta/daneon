import { PublicKey } from "@solana/web3.js";
import { DEMO_KAMINO_DEBT_PREFIX, DEMO_LP_PREFIX, demoUnderlyingMint } from "./demo/positions";
import { SOL_MINT, USDC_MINT } from "./solana-assets";
import { uiAmountToRawString } from "./swap-utils";
import { walletLedger } from "./wallet-ledger";
import { buildSafePoolPricesByMint, computePaperPortfolioStats, type PaperWalletState } from "@/lib/paper-wallet";
import type { SolanaPool } from "@/lib/types";

export interface SolanaWalletHolding {
  mint: string;
  symbol: string;
  name: string;
  logoUrl?: string | null;
  amount: number;
  amountRaw?: string;
  decimals: number;
  priceUsd: number;
  valueUsd: number;
  tokenProgram: "native-sol" | "spl-token" | "token-2022";
}

export interface SolanaWalletDefiPosition {
  id: string;
  protocol: "kamino" | "orca" | "raydium" | "meteora" | "jito" | "demo";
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
  balanceSlot?: number;
  unpricedCount?: number;
  defiIncomplete?: boolean;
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

  const totalUsdText = portfolio.tokenCount > 0 && portfolio.unpricedCount === portfolio.tokenCount
    ? (locale === "vi" ? "chưa xác định" : "unknown")
    : `$${Math.round(portfolio.totalValueUsd).toLocaleString("en-US")}`;

  if (locale === "en") {
    const t22NoteEn =
      portfolio.token2022Count > 0
        ? ` (${portfolio.token2022Count} Token-2022 account${portfolio.token2022Count === 1 ? "" : "s"})`
        : "";
    return `Analyze Solana wallet portfolio ${shortAddr} with ${portfolio.unpricedCount ? "priced subtotal" : "total value"} ${totalUsdText}${t22NoteEn} holding: ${holdingsText}. Simulate SOL crash stress-tests (-50% to +80%), CLMM LP fee yield + USDC/PAXG Gold hedge allocation, scenario PnL matrix, and drawdown chart.`;
  }

  const t22Note =
    portfolio.token2022Count > 0
      ? ` (có ${portfolio.token2022Count} tài khoản Token-2022)`
      : "";

  return `Phân tích danh mục ví Solana ${shortAddr} ${portfolio.unpricedCount ? "phần đã có giá" : "tổng giá trị"} ${totalUsdText}${t22Note} gồm: ${holdingsText}. Mô phỏng Stress-Test sập giá SOL (-50% đến +80%), tính lợi nhuận rải LP + tỷ trọng phòng vệ USDC/Vàng PAXG, ma trận kịch bản lãi/lỗ (USD & VND) và biểu đồ drawdown.`;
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
  const prices = buildSafePoolPricesByMint(pools);
  for (const [mint, price] of Object.entries(livePricesByMint ?? {})) {
    if (Number.isFinite(price) && price > 0) prices[mint] = price;
  }
  const stats = computePaperPortfolioStats(paperWallet, prices);
  const holdings: SolanaWalletHolding[] = [];
  const defiPositions: SolanaWalletDefiPosition[] = [];
  let unpricedCount = 0;
  if (paperWallet.usdcBalance > 0) {
    holdings.push({
      mint: USDC_MINT, symbol: "USDC", name: "USD Coin", decimals: 6,
      amount: paperWallet.usdcBalance, amountRaw: uiAmountToRawString(paperWallet.usdcBalance, 6),
      priceUsd: 1, valueUsd: stats.usdcBalance, tokenProgram: "spl-token",
    });
  }
  for (const pos of stats.positions) {
    const debt = pos.mint.startsWith(DEMO_KAMINO_DEBT_PREFIX);
    const mint = debt ? USDC_MINT : demoUnderlyingMint(pos.mint);
    if (mint !== USDC_MINT && !(prices[mint] > 0)) unpricedCount++;
    if (pos.mint.startsWith("defi:")) {
      const lp = pos.mint.startsWith(DEMO_LP_PREFIX);
      const venue = pos.mint.split(":")[2];
      const protocol = !lp ? "kamino" : venue === "raydium" || venue === "meteora" || venue === "orca" ? venue : "demo";
      defiPositions.push({
        id: pos.mint, mint, protocol, protocolLabel: protocol, label: pos.symbol,
        kind: debt ? "lending-borrow" : lp ? "clmm-lp" : "lending-deposit",
        symbol: pos.symbol, amountUi: pos.amount, valueUsd: pos.marketValueUsd, solscanUrl: "",
      });
      continue;
    }
    holdings.push({
      mint, symbol: pos.symbol, name: pos.symbol, decimals: pos.decimals, amount: pos.amount,
      amountRaw: uiAmountToRawString(pos.amount, pos.decimals),
      priceUsd: pos.livePriceUsd, valueUsd: pos.marketValueUsd,
      tokenProgram: mint === SOL_MINT ? "native-sol" : "spl-token",
    });
  }
  holdings.sort((a, b) => b.valueUsd - a.valueUsd);
  return {
    address: "DemoWallet1111111111111111111111111111111111",
    rpcSource: "demo-paper-wallet", fetchedAt: new Date().toISOString(),
    solBalance: paperWallet.positions[SOL_MINT]?.amount ?? 0, solPriceUsd: prices[SOL_MINT] ?? 0,
    totalValueUsd: stats.totalEquityUsd, tokenCount: holdings.length, token2022Count: 0,
    holdings, defiPositions, unpricedCount, defiIncomplete: paperWallet.readOnly,
  };
}

export function demoWalletLedgerReadOnly(
  paperWallet: PaperWalletState,
  pools: SolanaPool[],
  livePricesByMint?: Record<string, number>,
): boolean {
  return walletLedger(buildDemoWalletPortfolioSnapshot(paperWallet, pools, livePricesByMint)).readOnly;
}
