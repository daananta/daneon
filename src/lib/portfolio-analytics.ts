import {
  INITIAL_PAPER_USDC,
  computePaperPortfolioStats,
  type PaperWalletState,
} from "@/lib/paper-wallet";
import { STABLE_MINTS, walletLedger } from "./wallet-ledger";
import { KNOWN_MINT_DECIMALS } from "./solana-assets";
import type { SolanaWalletPortfolio } from "@/lib/solana-wallet-client";
import {
  DEMO_DEFI_MINT_PREFIX, DEMO_KAMINO_COLLATERAL_PREFIX, DEMO_KAMINO_SUPPLY_PREFIX,
  DEMO_KAMINO_DEBT_PREFIX, DEMO_LP_PREFIX, demoUnderlyingMint,
} from "@/lib/demo/positions";

export type PortfolioAssetGroup = "stable" | "crypto" | "rwa";
export type PortfolioRiskLevel = "low" | "medium" | "high" | "unknown";

export const PORTFOLIO_USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const PORTFOLIO_SOL_MINT = "So11111111111111111111111111111111111111112";

export * from "@/lib/demo/positions";

export type DemoDefiPositionKind =
  | "kamino-collateral"
  | "kamino-debt"
  | "kamino-supply"
  | "clmm-lp";

export function classifySyntheticDemoDefiMint(
  mint: string,
): DemoDefiPositionKind | null {
  if (!mint || !mint.startsWith(DEMO_DEFI_MINT_PREFIX)) return null;
  if (mint.startsWith(DEMO_KAMINO_COLLATERAL_PREFIX)) return "kamino-collateral";
  if (mint.startsWith(DEMO_KAMINO_DEBT_PREFIX)) return "kamino-debt";
  if (mint.startsWith(DEMO_KAMINO_SUPPLY_PREFIX)) return "kamino-supply";
  if (mint.startsWith(DEMO_LP_PREFIX)) return "clmm-lp";
  return null;
}

export function isSyntheticDemoDefiMint(mint: string): boolean {
  return Boolean(mint && mint.startsWith(DEMO_DEFI_MINT_PREFIX));
}

const STABLE_SYMBOLS = new Set<string>([
  "USDC",
  "USDT",
  "PYUSD",
  "USDS",
  "DAI",
  "FDUSD",
  "EURC",
]);

const RWA_MINTS = new Set<string>([
  "5GgRAEmv8ZxF2PR5hY72Qs5x1bnQ6UK2RbTPoqJ3wSwW", // PAXG (Token-2022)
  "C6oFsE8nXRDThzrMEQ5SxaNFGKoyyfWDDVPw37JKvPTe", // PAXG (Wormhole)
  "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh", // NVDAx
  "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB", // TSLAx
  "XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp", // AAPLx
  "XsCPL9dNWBMvFtTmwcCA5v3xWPSMEBCszbQdiLLq6aN", // GOOGLx
  "XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W", // SPYx
  "XsP7xzNPvEHS1m6qfanPUGjNmdnmsLKEoNAnHjdxxyZ", // MSTRx
  "A1KLoBrKBde8Ty9qtNQUtq3C2ortoC3u7twggz7sEto6", // USDY
]);

const KNOWN_TOKEN_2022_MINTS = new Set<string>([
  "5GgRAEmv8ZxF2PR5hY72Qs5x1bnQ6UK2RbTPoqJ3wSwW", // PAXG (Token-2022)
  "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh", // NVDAx
  "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB", // TSLAx
  "XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp", // AAPLx
  "XsCPL9dNWBMvFtTmwcCA5v3xWPSMEBCszbQdiLLq6aN", // GOOGLx
  "XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W", // SPYx
  "XsP7xzNPvEHS1m6qfanPUGjNmdnmsLKEoNAnHjdxxyZ", // MSTRx
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo", // PYUSD
]);

const RWA_SYMBOLS = new Set<string>([
  "PAXG",
  "XAUT",
  "NVDAX",
  "TSLAX",
  "AAPLX",
  "GOOGLX",
  "AMZNX",
  "METAX",
  "MSFTX",
  "SPYX",
  "MSTRX",
  "QQQX",
  "CRCLX",
  "COINX",
  "USDY",
  "OUSG",
  "ONDO",
  "GLDX",
]);

export const GROUP_COLORS: Record<PortfolioAssetGroup, string> = {
  stable: "#38bdf8",
  crypto: "#22c55e",
  rwa: "#f59e0b",
};

const SYMBOL_COLOR_MAP: Record<string, string> = {
  USDC: "#38bdf8",
  USDT: "#0ea5e9",
  PYUSD: "#0284c7",
  SOL: "#22c55e",
  WSOL: "#22c55e",
  CBBTC: "#f97316",
  WBTC: "#fb923c",
  WETH: "#818cf8",
  ETH: "#818cf8",
  JUP: "#10b981",
  PAXG: "#f59e0b",
  XAUT: "#eab308",
  NVDAX: "#60a5fa",
  TSLAX: "#ec4899",
  AAPLX: "#f472b6",
  BONK: "#facc15",
  WIF: "#fb7185",
  RAY: "#6366f1",
  JTO: "#14b8a6",
};

const FALLBACK_PALETTE = [
  "#60a5fa",
  "#14b8a6",
  "#f43f5e",
  "#6366f1",
  "#eab308",
  "#ec4899",
  "#06b6d4",
  "#84cc16",
];

export function classifyPortfolioAssetGroup(
  symbol: string,
  mint?: string,
): PortfolioAssetGroup {
  const cleanSym = symbol.trim().toUpperCase();
  if (mint) {
    const asset = demoUnderlyingMint(mint);
    if (STABLE_MINTS.has(asset)) return "stable";
    if (RWA_MINTS.has(asset)) return "rwa";
    return "crypto";
  }
  if (STABLE_SYMBOLS.has(cleanSym)) return "stable";
  return RWA_SYMBOLS.has(cleanSym) ? "rwa" : "crypto";
}

export function resolveAssetColor(
  symbol: string,
  group: PortfolioAssetGroup,
  fallbackIndex: number,
): string {
  const key = symbol.trim().toUpperCase();
  if (SYMBOL_COLOR_MAP[key]) return SYMBOL_COLOR_MAP[key];
  if (group === "stable") return GROUP_COLORS.stable;
  if (group === "rwa") return GROUP_COLORS.rwa;
  return FALLBACK_PALETTE[fallbackIndex % FALLBACK_PALETTE.length];
}

/**
 * Largest-remainder normalization to 0.1% precision so displayed donut/bar
 * percentages ALWAYS sum strictly to 100.0% whenever total > 0.
 */
export function normalizeAllocationPercentages(values: number[]): number[] {
  if (values.length === 0) return [];
  const clean = values.map((v) => (Number.isFinite(v) && v > 0 ? v : 0));
  const total = clean.reduce((acc, v) => acc + v, 0);
  if (total <= 0) return clean.map(() => 0);

  const exactTenths = clean.map((v) => (v / total) * 1000);
  const floors = exactTenths.map((t) => Math.floor(t));
  let remainder = 1000 - floors.reduce((acc, f) => acc + f, 0);

  const order = exactTenths
    .map((t, idx) => ({ idx, frac: t - Math.floor(t), val: clean[idx] }))
    .sort((a, b) => b.frac - a.frac || b.val - a.val);

  const adjusted = [...floors];
  for (let i = 0; i < order.length && remainder > 0; i += 1) {
    if (order[i].val > 0) {
      adjusted[order[i].idx] += 1;
      remainder -= 1;
    }
  }

  return adjusted.map((t) => Number((t / 10).toFixed(1)));
}

export interface PortfolioPositionRow {
  mint: string;
  symbol: string;
  name: string;
  group: PortfolioAssetGroup;
  color: string;
  amount: number;
  avgEntryPriceUsd: number | null;
  livePriceUsd: number;
  valueUsd: number;
  weightPct: number;
  unrealizedPnlUsd: number | null;
  unrealizedPnlPct: number | null;
  poolAddress: string;
  decimals: number;
  tokenProgram: "native-sol" | "spl-token" | "token-2022";
  canSellDemo: boolean;
  isDefiPosition?: boolean;
  positionId?: string;
  defiKind?: DemoDefiPositionKind;
}

export interface PortfolioGroupBreakdown {
  group: PortfolioAssetGroup;
  color: string;
  valueUsd: number;
  weightPct: number;
  count: number;
}

export interface PortfolioAnalyticsSnapshot {
  mode: "demo" | "live";
  totalEquityUsd: number;
  stableUsd: number;
  availableUsdcUsd: number;
  baselineUsdc: number | null;
  stablePct: number;
  positionsValueUsd: number;
  totalPnlUsd: number | null;
  totalPnlPct: number | null;
  realizedPnlUsd: number | null;
  unrealizedPnlUsd: number | null;
  riskLevel: PortfolioRiskLevel;
  riskySharePct: number | null;
  partial: boolean;
  grossAssetsUsd: number;
  rwaSharePct: number;
  topVolatileSymbol: string | null;
  topVolatileSharePct: number;
  topAssetSymbol: string | null;
  topAssetSharePct: number;
  token2022Count: number;
  defiDebtUsd?: number;
  demoDefiPositions?: PortfolioPositionRow[];
  rows: PortfolioPositionRow[];
  groups: PortfolioGroupBreakdown[];
}

function finalizeSnapshot(params: {
  mode: "demo" | "live";
  rawRows: Omit<PortfolioPositionRow, "weightPct" | "color">[];
  availableUsdcUsd: number;
  baselineUsdc: number | null;
  totalPnlUsd: number | null;
  totalPnlPct: number | null;
  realizedPnlUsd: number | null;
  unrealizedPnlUsd: number | null;
  token2022Count: number;
  debtUsd?: number;
  partial?: boolean;
  demoDefiPositions?: PortfolioPositionRow[];
}): PortfolioAnalyticsSnapshot {
  const sorted = [...params.rawRows]
    .filter((r) => Number.isFinite(r.valueUsd) && r.valueUsd > 0)
    .sort((a, b) => b.valueUsd - a.valueUsd);

  const grossAssetsUsd = sorted.reduce((acc, r) => acc + r.valueUsd, 0);
  const cleanDebtUsd =
    typeof params.debtUsd === "number" &&
    Number.isFinite(params.debtUsd) &&
    params.debtUsd > 0
      ? Number(params.debtUsd.toFixed(6))
      : 0;
  const totalEquityUsd = params.mode === "demo"
    ? Number((grossAssetsUsd - cleanDebtUsd).toFixed(6))
    : Number((grossAssetsUsd - cleanDebtUsd).toFixed(2));
  const weights = normalizeAllocationPercentages(sorted.map((r) => r.valueUsd));

  const rows: PortfolioPositionRow[] = sorted.map((r, idx) => ({
    ...r,
    weightPct: weights[idx] ?? 0,
    color: resolveAssetColor(r.symbol, r.group, idx),
  }));

  const groupTotals: Record<
    PortfolioAssetGroup,
    { valueUsd: number; count: number }
  > = {
    stable: { valueUsd: 0, count: 0 },
    crypto: { valueUsd: 0, count: 0 },
    rwa: { valueUsd: 0, count: 0 },
  };

  for (const row of rows) {
    groupTotals[row.group].valueUsd += row.valueUsd;
    groupTotals[row.group].count += 1;
  }

  const groupOrder: PortfolioAssetGroup[] = ["stable", "crypto", "rwa"];
  const groupWeights = normalizeAllocationPercentages(
    groupOrder.map((g) => groupTotals[g].valueUsd),
  );
  const groups: PortfolioGroupBreakdown[] = groupOrder.map((g, idx) => ({
    group: g,
    color: GROUP_COLORS[g],
    valueUsd: Number(groupTotals[g].valueUsd.toFixed(2)),
    weightPct: groupWeights[idx] ?? 0,
    count: groupTotals[g].count,
  }));

  const stableUsd = Number(groupTotals.stable.valueUsd.toFixed(2));
  const stablePct = groups.find((g) => g.group === "stable")?.weightPct ?? 0;
  const cryptoPct = groups.find((g) => g.group === "crypto")?.weightPct ?? 0;
  const rwaSharePct = groups.find((g) => g.group === "rwa")?.weightPct ?? 0;
  const positionsValueUsd = Number(
    Math.max(0, grossAssetsUsd - stableUsd).toFixed(2),
  );
  const riskySharePct =
    grossAssetsUsd > 0 ? Number(Math.max(0, 100 - stablePct).toFixed(1)) : 0;

  const topAsset = rows[0] ?? null;
  const topVolatile = rows.find((r) => r.group !== "stable") ?? null;
  const topVolatileSharePct = topVolatile?.weightPct ?? 0;

  let riskLevel: PortfolioRiskLevel = "low";
  if (params.partial) riskLevel = "unknown";
  else if (cleanDebtUsd > 0 && totalEquityUsd <= 0) {
    riskLevel = "high";
  } else if (grossAssetsUsd > 0) {
    if (cryptoPct >= 75 || topVolatileSharePct >= 60) {
      riskLevel = "high";
    } else if (cryptoPct >= 35 || topVolatileSharePct >= 30 || riskySharePct >= 50) {
      riskLevel = "medium";
    }
  }

  return {
    mode: params.mode,
    totalEquityUsd,
    stableUsd,
    availableUsdcUsd: Number(Math.max(0, params.availableUsdcUsd).toFixed(params.mode === "demo" ? 6 : 2)),
    baselineUsdc: params.baselineUsdc,
    stablePct,
    positionsValueUsd,
    totalPnlUsd: params.totalPnlUsd,
    totalPnlPct: params.totalPnlPct,
    realizedPnlUsd: params.realizedPnlUsd,
    unrealizedPnlUsd: params.unrealizedPnlUsd,
    riskLevel,
    partial: !!params.partial,
    grossAssetsUsd,
    riskySharePct: params.partial ? null : riskySharePct,
    rwaSharePct,
    topVolatileSymbol: topVolatile?.symbol ?? null,
    topVolatileSharePct,
    topAssetSymbol: topAsset?.symbol ?? null,
    topAssetSharePct: topAsset?.weightPct ?? 0,
    token2022Count: params.token2022Count,
    defiDebtUsd: cleanDebtUsd,
    demoDefiPositions: params.demoDefiPositions ?? [],
    rows,
    groups,
  };
}

export function buildDemoPortfolioAnalytics(
  paperWallet: PaperWalletState,
  livePricesByMint: Record<string, number>,
): PortfolioAnalyticsSnapshot {
  const stats = computePaperPortfolioStats(paperWallet, livePricesByMint);
  const rawRows: Omit<PortfolioPositionRow, "weightPct" | "color">[] = [];

  if (stats.usdcBalance > 0) {
    rawRows.push({
      mint: PORTFOLIO_USDC_MINT,
      symbol: "USDC",
      name: "USD Coin",
      group: "stable",
      amount: stats.usdcBalance,
      avgEntryPriceUsd: 1,
      livePriceUsd: 1,
      valueUsd: stats.usdcBalance,
      unrealizedPnlUsd: 0,
      unrealizedPnlPct: 0,
      poolAddress: "",
      decimals: 6,
      tokenProgram: "spl-token",
      canSellDemo: false,
    });
  }

  let demoToken2022Count = 0;
  let defiDebtUsd = 0;
  const demoDefiPositions: PortfolioPositionRow[] = [];

  for (const pos of stats.positions) {
    const defiKind = classifySyntheticDemoDefiMint(pos.mint);
    if (defiKind === "kamino-debt") {
      const absDebt = Math.abs(pos.marketValueUsd);
      if (absDebt > 0) {
        defiDebtUsd += absDebt;
        demoDefiPositions.push({
          mint: pos.mint,
          symbol: pos.symbol,
          name: pos.symbol,
          group: "stable",
          color: "#ef4444",
          amount: pos.amount,
          avgEntryPriceUsd: 1,
          livePriceUsd: 1,
          valueUsd: -absDebt,
          weightPct: 0,
          unrealizedPnlUsd: 0,
          unrealizedPnlPct: 0,
          poolAddress: "",
          decimals: pos.decimals,
          tokenProgram: "spl-token",
          canSellDemo: false,
          isDefiPosition: true,
          defiKind: "kamino-debt",
        });
      }
      continue;
    }

    const isDefiPos = defiKind !== null;
    const tokenProgram: PortfolioPositionRow["tokenProgram"] =
      pos.mint === PORTFOLIO_SOL_MINT
        ? "native-sol"
        : KNOWN_TOKEN_2022_MINTS.has(pos.mint)
          ? "token-2022"
          : "spl-token";
    if (tokenProgram === "token-2022") demoToken2022Count += 1;
    const group = classifyPortfolioAssetGroup(pos.symbol, pos.mint);
    const rowBase: Omit<PortfolioPositionRow, "weightPct" | "color"> = {
      mint: pos.mint,
      symbol: pos.symbol,
      name: pos.symbol,
      group,
      amount: pos.amount,
      avgEntryPriceUsd: pos.avgEntryPriceUsd,
      livePriceUsd: pos.livePriceUsd,
      valueUsd: pos.marketValueUsd,
      unrealizedPnlUsd: pos.unrealizedPnlUsd,
      unrealizedPnlPct: pos.unrealizedPnlPct,
      poolAddress: pos.poolAddress,
      decimals: pos.decimals,
      tokenProgram,
      canSellDemo: !isDefiPos,
      ...(isDefiPos ? { isDefiPosition: true, defiKind } : {}),
    };
    rawRows.push(rowBase);
    if (isDefiPos && pos.amount > 0) {
      demoDefiPositions.push({
        ...rowBase,
        weightPct: 0,
        color: resolveAssetColor(pos.symbol, group, demoDefiPositions.length),
      });
    }
  }

  return finalizeSnapshot({
    mode: "demo",
    rawRows,
    availableUsdcUsd: stats.usdcBalance,
    baselineUsdc: stats.depositedUsdc,
    totalPnlUsd: stats.totalPnlUsd,
    totalPnlPct: stats.totalPnlPct,
    realizedPnlUsd: stats.realizedPnlUsd,
    unrealizedPnlUsd: stats.unrealizedPnlUsd,
    token2022Count: demoToken2022Count,
    debtUsd: defiDebtUsd,
    partial: paperWallet.readOnly || stats.positions.some(p => {
      const mint = demoUnderlyingMint(p.mint);
      return !p.mint.startsWith(DEMO_KAMINO_DEBT_PREFIX) && mint !== PORTFOLIO_USDC_MINT &&
        !(Number.isFinite(livePricesByMint[mint]) && livePricesByMint[mint] > 0);
    }),
    demoDefiPositions,
  });
}

export function buildLivePortfolioAnalytics(
  portfolio: SolanaWalletPortfolio | null,
  livePricesByMint: Record<string, number>,
  poolAddressByMint: Record<string, string>,
): PortfolioAnalyticsSnapshot {
  if (!portfolio) {
    return finalizeSnapshot({
      mode: "live",
      rawRows: [], partial: true,
      availableUsdcUsd: 0,
      baselineUsdc: null,
      totalPnlUsd: null,
      totalPnlPct: null,
      realizedPnlUsd: null,
      unrealizedPnlUsd: null,
      token2022Count: 0,
    });
  }

  const ledger = walletLedger(portfolio);
  const rawRows: Omit<PortfolioPositionRow, "weightPct" | "color">[] =
    ledger.spotRows
      .filter((h) => Number.isFinite(h.amount) && h.amount > 0)
      .map((h) => {
        const group = classifyPortfolioAssetGroup(h.symbol, h.mint);
        const tickPrice = livePricesByMint[h.mint];
        const livePriceUsd =
          typeof tickPrice === "number" &&
          Number.isFinite(tickPrice) &&
          tickPrice > 0
            ? tickPrice
            : Number.isFinite(h.priceUsd) && h.priceUsd > 0
              ? h.priceUsd
              : 0;
        const valueUsd = h.amount * livePriceUsd;
        return {
          mint: h.mint,
          symbol: h.symbol,
          name: h.name || h.symbol,
          group,
          amount: h.amount,
          avgEntryPriceUsd: null,
          livePriceUsd,
          valueUsd,
          unrealizedPnlUsd: null,
          unrealizedPnlPct: null,
          poolAddress: poolAddressByMint[h.mint] ?? "",
          decimals: h.decimals,
          tokenProgram: h.tokenProgram,
          canSellDemo: false,
        };
      });

  const liveUsdcUsd = rawRows
    .filter((r) => r.mint === PORTFOLIO_USDC_MINT)
    .reduce((sum, r) => sum + r.valueUsd, 0);

  // Keep protocol marks tied to their obligation. They are not liquid wallet balances.
  for (const p of ledger.assets) {
    const mint = p.mint ?? "";
    const amount = p.amountUi && p.amountUi > 0 ? p.amountUi : 0;
    rawRows.push({
      mint, positionId: p.id, symbol: p.symbol, name: p.label,
      group: mint ? classifyPortfolioAssetGroup(p.symbol, mint) : "crypto",
      amount, livePriceUsd: amount ? p.valueUsd / amount : 0, avgEntryPriceUsd: null, valueUsd: p.valueUsd,
      unrealizedPnlPct: null, unrealizedPnlUsd: null, poolAddress: "",
      decimals: KNOWN_MINT_DECIMALS[mint] ?? 0, tokenProgram: KNOWN_TOKEN_2022_MINTS.has(mint) ? "token-2022" : "spl-token",
      isDefiPosition: true, defiKind: p.kind === "clmm-lp" ? "clmm-lp" : "kamino-collateral", canSellDemo: false,
    });
  }
  return finalizeSnapshot({
    mode: "live",
    rawRows,
    debtUsd: ledger.debt, partial: ledger.partial,
    availableUsdcUsd: liveUsdcUsd,
    baselineUsdc: null,
    totalPnlUsd: null,
    totalPnlPct: null,
    realizedPnlUsd: null,
    unrealizedPnlUsd: null,
    token2022Count: portfolio.token2022Count,
  });
}

export function formatInitialDemoBaseline(): string {
  return `$${INITIAL_PAPER_USDC.toLocaleString("en-US")}`;
}
