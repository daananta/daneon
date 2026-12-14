export type ChartTimeframe = "1m" | "5m" | "15m" | "1h" | "4h" | "1d";

export interface TerminalCandle {
  time: number; // unix timestamp in seconds, strictly ascending & deduplicated
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface MultiWindowMetric {
  m5: number | null;
  m15: number | null;
  m30: number | null;
  h1: number | null;
  h6: number | null;
  h24: number | null;
}

export interface WindowTxStats {
  buys: number | null;
  sells: number | null;
  buyers: number | null;
  sellers: number | null;
  uniqueTraders: number | null;
}

export interface TerminalPoolDetail {
  observation?: import("@/lib/types").SolanaPool["observation"];
  clmmObservation?: import("@/lib/market-risk/pool-fees").ClmmObservation;
  quotePriceUsd?: number;
  address: string;
  name: string;
  dexId: string;
  dexName: string;
  feeTierBps: number | null;
  feeObservation?: import("@/lib/market-risk/pool-fees").FeeObservation;
  poolCreatedAt: string | null;
  baseToken: {
    address: string;
    symbol: string;
    name: string;
    decimals: number | null;
    imageUrl: string | null;
    coingeckoCoinId: string | null;
  };
  quoteToken: {
    address: string;
    symbol: string;
    name: string;
    decimals: number | null;
    imageUrl: string | null;
  };
  priceUsd: number;
  priceNative: number | null;
  marketCapUsd: number | null;
  fdvUsd: number | null;
  reserveUsd: number | null;
  priceChangePct: MultiWindowMetric;
  volumeUsd: MultiWindowMetric;
  transactions: {
    m5: WindowTxStats;
    h1: WindowTxStats;
    h6: WindowTxStats;
    h24: WindowTxStats;
  };
  geckoTerminalUrl: string;
  jupiterSwapUrl: string;
  solscanTokenUrl: string;
}

export interface TerminalTradeItem {
  txHash: string;
  timestamp: string;
  kind: "buy" | "sell";
  priceUsd: number;
  fromTokenAmount: number;
  toTokenAmount: number;
  volumeUsd: number;
  makerAddress: string;
  isWhale: boolean;
  isAnomalous: boolean;
}

export interface TerminalTopHolder {
  rank: number | null;
  address: string;
  label: string | null;
  amount: number;
  percentage: number | null;
  valueUsd: number | null;
}

export interface TerminalRelatedPool {
  address: string;
  name: string;
  dexName: string;
  priceUsd: number;
  priceChange24hPct: number | null;
  volume24hUsd: number;
  reserveUsd: number;
  txns24h: number | null;
  feeTierBps: number | null;
  feeObservation?: import("@/lib/market-risk/pool-fees").FeeObservation;
}

export interface TerminalCoinOverview {
  coingeckoCoinId: string | null;
  name: string;
  symbol: string;
  imageUrl: string | null;
  description: string | null;
  categories: string[];
  marketCapRank: number | null;
  marketCapUsd: number | null;
  fdvUsd: number | null;
  high24hUsd: number | null;
  low24hUsd: number | null;
  athUsd: number | null;
  athChangePct: number | null;
  athDate: string | null;
  atlUsd: number | null;
  atlChangePct: number | null;
  atlDate: string | null;
  circulatingSupply: number | null;
  totalSupply: number | null;
  maxSupply: number | null;
  priceChange7dPct: number | null;
  priceChange30dPct: number | null;
  gtScore: number | null;
  gtVerified: boolean;
  isHoneypot: boolean | null;
  mintAuthority: string | null;
  freezeAuthority: string | null;
  links: {
    homepage: string | null;
    twitter: string | null;
    telegram: string | null;
    discord: string | null;
  };
}

export interface TerminalMarketCoin {
  id: string;
  symbol: string;
  name: string;
  image: string;
  solanaMint?: string | null;
  currentPrice: number;
  marketCap: number | null;
  marketCapRank: number | null;
  fdv: number | null;
  totalVolume: number | null;
  high24h: number | null;
  low24h: number | null;
  priceChange1hPct: number | null;
  priceChange24hPct: number | null;
  priceChange7dPct: number | null;
  circulatingSupply: number | null;
  totalSupply: number | null;
  maxSupply: number | null;
  ath: number | null;
  athChangePct: number | null;
  sparkline7d: number[];
}
