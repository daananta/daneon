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

export interface SolanaWalletPortfolio {
  address: string;
  solBalance: number;
  solPriceUsd: number;
  totalValueUsd: number;
  tokenCount: number;
  token2022Count: number;
  holdings: SolanaWalletHolding[];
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
    label: "toly.sol (Solana Co-Founder)",
    tag: "SOL · BONK · Token-2022",
    address: "86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY",
  },
  {
    label: "Binance Solana Vault",
    tag: "SOL · JUP · WIF · BONK",
    address: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM",
  },
];

const BASE58_PUBKEY_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function isValidSolanaPubkey(addr: string): boolean {
  if (typeof addr !== "string") return false;
  return BASE58_PUBKEY_RE.test(addr.trim());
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

function formatHoldingAmount(amount: number): string {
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
    return `Analyze Solana wallet portfolio ${shortAddr} with total value ${totalUsdText}${t22NoteEn} holding: ${holdingsText}. Build an AI Micro-App simulating SOL crash stress-tests (-50% to +80%), CLMM LP fee yield + USDC/PAXG Gold hedge allocation, USD & VND scenario PnL matrix, and drawdown chart.`;
  }

  const t22Note =
    portfolio.token2022Count > 0
      ? ` (có ${portfolio.token2022Count} tài khoản Token-2022)`
      : "";

  return `Phân tích danh mục ví Solana ${shortAddr} tổng giá trị ${totalUsdText}${t22Note} gồm: ${holdingsText}. Tạo AI Micro-App mô phỏng Stress-Test sập giá SOL (-50% đến +80%), tính lợi nhuận rải LP + tỷ trọng phòng vệ USDC/Vàng PAXG, ma trận kịch bản lãi/lỗ (USD & VND) và biểu đồ drawdown.`;
}
