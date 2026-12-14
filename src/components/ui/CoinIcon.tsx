"use client";

import { useState } from "react";

/**
 * Curated official token logo URLs (CoinGecko CDN, verified live) indexed by
 * canonical Solana mint address and normalized uppercase symbol.
 */
const LOGO_URLS = {
  SOL: "https://coin-images.coingecko.com/coins/images/4128/small/solana.png",
  USDC: "https://coin-images.coingecko.com/coins/images/6319/large/USDC.png?1769615602",
  USDT: "https://coin-images.coingecko.com/coins/images/325/large/Tether.png?1696501661",
  JITOSOL:
    "https://coin-images.coingecko.com/coins/images/28046/large/JitoSOL_Token_Logo_Green.png?1779807693",
  MSOL: "https://coin-images.coingecko.com/coins/images/17752/large/mSOL.png?1696517278",
  BSOL: "https://coin-images.coingecko.com/coins/images/26636/large/blazesolana.png?1696525709",
  PAXG: "https://coin-images.coingecko.com/coins/images/9519/large/asset-paxg.png?1785284785",
  JUP: "https://coin-images.coingecko.com/coins/images/34188/large/jup.png?1704266489",
  BONK: "https://coin-images.coingecko.com/coins/images/28600/large/bonk.jpg?1696527587",
  RAY: "https://coin-images.coingecko.com/coins/images/13928/large/PSigc4ie_400x400.jpg?1696513668",
  WIF: "https://coin-images.coingecko.com/coins/images/33566/large/dogwifhat.jpg?1702499428",
  PYTH: "https://coin-images.coingecko.com/coins/images/31924/large/pyth.png?1701245725",
  PYUSD:
    "https://coin-images.coingecko.com/coins/images/31212/large/PYUSD_Token_Logo_2x.png?1765987788",
  CBBTC:
    "https://coin-images.coingecko.com/coins/images/40143/large/cbbtc.webp?1726136727",
  WETH: "https://coin-images.coingecko.com/coins/images/2518/small/weth.png",
  WBTC: "https://coin-images.coingecko.com/coins/images/23004/large/WBTC_wh_small.png?1696522299",
  ORCA: "https://coin-images.coingecko.com/coins/images/17547/large/Orca_Logo.png?1696517083",
  KMNO: "https://coin-images.coingecko.com/coins/images/35801/large/Kamino_200x200.png?1767944671",
  DRIFT:
    "https://coin-images.coingecko.com/coins/images/37509/large/DRIFT.png?1715842607",
  JTO: "https://coin-images.coingecko.com/coins/images/33228/large/jto.png?1701137022",
  POPCAT:
    "https://coin-images.coingecko.com/coins/images/33760/large/image.jpg?1702964227",
  PENGU:
    "https://coin-images.coingecko.com/coins/images/52622/large/PUDGY_PENGUINS_PENGU_PFP.png?1733809110",
  FARTCOIN:
    "https://coin-images.coingecko.com/coins/images/50891/large/fart.jpg?1729503972",
  TRUMP:
    "https://coin-images.coingecko.com/coins/images/53746/large/trump.png?1737171561",
  MEW: "https://coin-images.coingecko.com/coins/images/36440/large/MEW.png?1711442286",
  RNDR: "https://coin-images.coingecko.com/coins/images/11636/large/rndr.png?1696511529",
  HNT: "https://coin-images.coingecko.com/coins/images/4284/large/helium_logo_use.png?1748092589",
  JLP: "https://coin-images.coingecko.com/coins/images/33094/large/jlp.png?1700631386",
  USDS: "https://coin-images.coingecko.com/coins/images/39926/large/usds.webp?1726666683",
  USDY: "https://coin-images.coingecko.com/coins/images/31700/large/usdy_%281%29.png?1696530524",
  JUPSOL:
    "https://coin-images.coingecko.com/coins/images/37482/large/jupsol.png?1714473916",
  INF: "https://coin-images.coingecko.com/coins/images/18468/large/infSOL.png?1710325032",
  EURC: "https://coin-images.coingecko.com/coins/images/26045/large/EURC.png?1769615705",
  NVDAX:
    "https://coin-images.coingecko.com/coins/images/55633/large/Ticker_NVDA__Company_Name_NVIDIA_Corp__size_200x200_2x.png?1746862704",
  TSLAX:
    "https://coin-images.coingecko.com/coins/images/55638/large/Ticker_TSLA__Company_Name_Tesla_Inc.__size_200x200_2x.png?1746863299",
  AAPLX:
    "https://coin-images.coingecko.com/coins/images/55586/large/Ticker_AAPL__Company_Name_Apple_Inc.__size_200x200_2x.png?1746807196",
  SPYX: "https://coin-images.coingecko.com/coins/images/66695/large/Ticker_SPX__Company_Name_SP500__size_200x200_2x.png?1750266819",
} as const;

export const CURATED_LOGO_BY_MINT: Readonly<Record<string, string>> = {
  So11111111111111111111111111111111111111112: LOGO_URLS.SOL,
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: LOGO_URLS.USDC,
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: LOGO_URLS.USDT,
  J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: LOGO_URLS.JITOSOL,
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: LOGO_URLS.MSOL,
  bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1: LOGO_URLS.BSOL,
  "5GgRAEmv8ZxF2PR5hY72Qs5x1bnQ6UK2RbTPoqJ3wSwW": LOGO_URLS.PAXG,
  C6oFsE8nXRDThzrMEQ5SxaNFGKoyyfWDDVPw37JKvPTe: LOGO_URLS.PAXG,
  JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: LOGO_URLS.JUP,
  DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263: LOGO_URLS.BONK,
  "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R": LOGO_URLS.RAY,
  EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm: LOGO_URLS.WIF,
  HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3: LOGO_URLS.PYTH,
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo": LOGO_URLS.PYUSD,
  cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij: LOGO_URLS.CBBTC,
  "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs": LOGO_URLS.WETH,
  "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh": LOGO_URLS.WBTC,
  orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE: LOGO_URLS.ORCA,
  KMNo3nJsBXfcpJTVhZcXLW7RmTwTt4GVFE7suUBo9sS: LOGO_URLS.KMNO,
  DriFtupJYLTosbwoN8koMbEYSx54aFAVLddWsbksjwg7: LOGO_URLS.DRIFT,
  jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL: LOGO_URLS.JTO,
  "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr": LOGO_URLS.POPCAT,
  "2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv": LOGO_URLS.PENGU,
  "2zMMhcVQEXDtdEjfvsFS7oBbD79t5uE83X9F9P3y9999": LOGO_URLS.PENGU,
  "9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump": LOGO_URLS.FARTCOIN,
  "6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN": LOGO_URLS.TRUMP,
  MEW1gQWJ3nEXg2qgERiKu7FAFj79PHvQVREQUzScPP5: LOGO_URLS.MEW,
  rndrizKT3MK1iimdxRdWabcF7Zg7AR5T4nud4EkHBof: LOGO_URLS.RNDR,
  hntyVP6YFm1Hg25TN9WGLqM12b8TQmcknKrdu1oxWux: LOGO_URLS.HNT,
  "27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4": LOGO_URLS.JLP,
  USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA: LOGO_URLS.USDS,
  A1KLoBrKBde8Ty9qtNQUtq3C2ortoC3u7twggz7sEto6: LOGO_URLS.USDY,
  jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v: LOGO_URLS.JUPSOL,
  "5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm": LOGO_URLS.INF,
  HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr: LOGO_URLS.EURC,
  Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh: LOGO_URLS.NVDAX,
  XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB: LOGO_URLS.TSLAX,
  XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp: LOGO_URLS.AAPLX,
  XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W: LOGO_URLS.SPYX,
};

export const CURATED_LOGO_BY_SYMBOL: Readonly<Record<string, string>> = {
  SOL: LOGO_URLS.SOL,
  WSOL: LOGO_URLS.SOL,
  USDC: LOGO_URLS.USDC,
  USDT: LOGO_URLS.USDT,
  JITOSOL: LOGO_URLS.JITOSOL,
  MSOL: LOGO_URLS.MSOL,
  BSOL: LOGO_URLS.BSOL,
  PAXG: LOGO_URLS.PAXG,
  JUP: LOGO_URLS.JUP,
  BONK: LOGO_URLS.BONK,
  RAY: LOGO_URLS.RAY,
  WIF: LOGO_URLS.WIF,
  PYTH: LOGO_URLS.PYTH,
  PYUSD: LOGO_URLS.PYUSD,
  CBBTC: LOGO_URLS.CBBTC,
  WETH: LOGO_URLS.WETH,
  ETH: LOGO_URLS.WETH,
  WBTC: LOGO_URLS.WBTC,
  BTC: LOGO_URLS.WBTC,
  ORCA: LOGO_URLS.ORCA,
  KMNO: LOGO_URLS.KMNO,
  DRIFT: LOGO_URLS.DRIFT,
  JTO: LOGO_URLS.JTO,
  POPCAT: LOGO_URLS.POPCAT,
  PENGU: LOGO_URLS.PENGU,
  FARTCOIN: LOGO_URLS.FARTCOIN,
  TRUMP: LOGO_URLS.TRUMP,
  MEW: LOGO_URLS.MEW,
  RNDR: LOGO_URLS.RNDR,
  RENDER: LOGO_URLS.RNDR,
  HNT: LOGO_URLS.HNT,
  JLP: LOGO_URLS.JLP,
  USDS: LOGO_URLS.USDS,
  USDY: LOGO_URLS.USDY,
  JUPSOL: LOGO_URLS.JUPSOL,
  INF: LOGO_URLS.INF,
  EURC: LOGO_URLS.EURC,
  NVDAX: LOGO_URLS.NVDAX,
  TSLAX: LOGO_URLS.TSLAX,
  AAPLX: LOGO_URLS.AAPLX,
  SPYX: LOGO_URLS.SPYX,
};

const FALLBACK_BADGE_COLORS = [
  "#60a5fa",
  "#34d399",
  "#f59e0b",
  "#a78bfa",
  "#fb7185",
  "#22d3ee",
  "#f97316",
  "#84cc16",
] as const;

const NON_PAIR_WORDS = new Set([
  "TOKEN",
  "2022",
  "CLMM",
  "LP",
  "DEBT",
  "COLLAT",
  "COLLATERAL",
  "SUPPLY",
  "DEPOSIT",
  "BORROW",
  "KAMINO",
  "ORCA",
  "RAYDIUM",
  "METEORA",
  "JITO",
  "DEMO",
  "ON",
  "CHAIN",
]);

function normalizeSymbolToken(raw: string): string {
  return raw.trim().replace(/^\$/, "").toUpperCase();
}

function isSafeImageSrc(url: string | null | undefined): url is string {
  if (typeof url !== "string") return false;
  const trimmed = url.trim();
  return (
    trimmed.startsWith("https://") ||
    trimmed.startsWith("data:image/") ||
    trimmed.startsWith("/")
  );
}

/**
 * Unwraps synthetic demo DeFi mints like:
 * - `defi:kamino-collateral:<realMint>` -> `<realMint>`
 * - `defi:kamino-debt:<realMint>` -> `<realMint>`
 * - `defi:kamino-supply:<realMint>` -> `<realMint>`
 * Returns null for LP synthetic mints (which wrap a pool address, not a token mint).
 */
export function unwrapCanonicalMint(mint?: string | null): string | null {
  if (!mint) return null;
  const trimmed = mint.trim();
  if (!trimmed || trimmed === "__others__") return null;
  if (trimmed.startsWith("defi:lp:") && !trimmed.includes(":inventory:")) return null;
  if (trimmed.startsWith("defi:")) {
    const parts = trimmed.split(":");
    const candidate = parts[parts.length - 1]?.trim();
    return candidate && candidate.length >= 32 ? candidate : null;
  }
  return trimmed;
}

/**
 * Extracts a clean display symbol or LP pair from free-form DeFi labels:
 * - `"SOL/USDC LP"` -> `{ primary: "SOL", secondary: "USDC" }`
 * - `"jitoSOL (Kamino Collat)"` -> `{ primary: "JITOSOL" }`
 * - `"Kamino USDC Debt"` -> `{ primary: "USDC" }`
 */
export function parseCoinSymbolSpec(
  symbol: string,
  pairSecondarySymbol?: string | null
): {
  primary: string;
  secondary: string | null;
  isOthersBucket: boolean;
} {
  const raw = symbol.trim();
  if (!raw || /^(?:khác|others)\b/i.test(raw)) {
    return { primary: raw || "?", secondary: null, isOthersBucket: true };
  }

  if (pairSecondarySymbol && pairSecondarySymbol.trim()) {
    return {
      primary: extractSingleSymbol(raw),
      secondary: extractSingleSymbol(pairSecondarySymbol),
      isOthersBucket: false,
    };
  }

  // Explicit slash pair: e.g. "SOL/USDC LP", "Orca jitoSOL/SOL CLMM"
  const slashMatch = raw.match(
    /\b(\$?[A-Za-z0-9]{2,12})\s*\/\s*(\$?[A-Za-z0-9]{2,12})\b/
  );
  if (slashMatch) {
    const left = normalizeSymbolToken(slashMatch[1]);
    const right = normalizeSymbolToken(slashMatch[2]);
    if (!NON_PAIR_WORDS.has(left) && !NON_PAIR_WORDS.has(right)) {
      return { primary: left, secondary: right, isOthersBucket: false };
    }
  }

  // Hyphenated LP pair: e.g. "SOL-USDC LP" or "SOL-USDC" when both are known tokens
  const hyphenMatch = raw.match(
    /\b(\$?[A-Za-z0-9]{2,12})\s*[-–]\s*(\$?[A-Za-z0-9]{2,12})\b/
  );
  if (hyphenMatch) {
    const left = normalizeSymbolToken(hyphenMatch[1]);
    const right = normalizeSymbolToken(hyphenMatch[2]);
    const hasLpHint = /\b(?:LP|CLMM|POOL)\b/i.test(raw);
    const bothKnown =
      Boolean(CURATED_LOGO_BY_SYMBOL[left]) &&
      Boolean(CURATED_LOGO_BY_SYMBOL[right]);
    if (
      !NON_PAIR_WORDS.has(left) &&
      !NON_PAIR_WORDS.has(right) &&
      (bothKnown || (hasLpHint && (CURATED_LOGO_BY_SYMBOL[left] || CURATED_LOGO_BY_SYMBOL[right])))
    ) {
      return { primary: left, secondary: right, isOthersBucket: false };
    }
  }

  return {
    primary: extractSingleSymbol(raw),
    secondary: null,
    isOthersBucket: false,
  };
}

function extractSingleSymbol(raw: string): string {
  const withoutParens = raw.replace(/\([^)]*\)/g, " ").trim();
  const direct = normalizeSymbolToken(withoutParens);
  if (CURATED_LOGO_BY_SYMBOL[direct]) return direct;

  // Scan words (handles "Kamino USDC Debt", "Kamino jitoSOL Collateral", etc.)
  const words = raw
    .replace(/[()[\],·•:]/g, " ")
    .split(/\s+/)
    .map(normalizeSymbolToken)
    .filter(Boolean);

  for (const word of words) {
    if (CURATED_LOGO_BY_SYMBOL[word]) {
      return word;
    }
  }

  // Handle k-prefixed lending receipts like "kUSDC", "kjitoSOL"
  for (const word of words) {
    if (word.startsWith("K") && word.length >= 4) {
      const stripped = word.slice(1);
      if (CURATED_LOGO_BY_SYMBOL[stripped]) {
        return stripped;
      }
    }
  }

  const firstClean = words.find((w) => !NON_PAIR_WORDS.has(w)) ?? direct;
  return firstClean || raw.trim().toUpperCase();
}

export function resolveCoinLogoUrl(
  symbol: string,
  mint?: string | null,
  explicitImageUrl?: string | null
): string | null {
  if (isSafeImageSrc(explicitImageUrl)) {
    return explicitImageUrl.trim();
  }
  const canonicalMint = unwrapCanonicalMint(mint);
  if (canonicalMint && CURATED_LOGO_BY_MINT[canonicalMint]) {
    return CURATED_LOGO_BY_MINT[canonicalMint];
  }
  const cleanSym = extractSingleSymbol(symbol);
  if (CURATED_LOGO_BY_SYMBOL[cleanSym]) {
    return CURATED_LOGO_BY_SYMBOL[cleanSym];
  }
  return null;
}

function pickMonogramColor(symbol: string, fallbackColor?: string): string {
  if (fallbackColor && /^#[0-9a-f]{6}$/i.test(fallbackColor.trim())) {
    return fallbackColor.trim();
  }
  let hash = 0;
  for (let i = 0; i < symbol.length; i += 1) {
    hash = (hash * 31 + symbol.charCodeAt(i)) >>> 0;
  }
  return FALLBACK_BADGE_COLORS[hash % FALLBACK_BADGE_COLORS.length];
}

function SingleCoinCircle({
  symbol,
  mint,
  imageUrl,
  size,
  fallbackColor,
  isOthersBucket = false,
  className = "",
}: {
  symbol: string;
  mint?: string | null;
  imageUrl?: string | null;
  size: number;
  fallbackColor?: string;
  isOthersBucket?: boolean;
  className?: string;
}) {
  const [failedUrls, setFailedUrls] = useState<string[]>([]);

  const candidates: string[] = [];
  if (!isOthersBucket) {
    if (isSafeImageSrc(imageUrl)) {
      candidates.push(imageUrl.trim());
    }
    const canonicalMint = unwrapCanonicalMint(mint);
    if (canonicalMint && CURATED_LOGO_BY_MINT[canonicalMint]) {
      const byMint = CURATED_LOGO_BY_MINT[canonicalMint];
      if (!candidates.includes(byMint)) candidates.push(byMint);
    }
    const cleanSym = normalizeSymbolToken(symbol);
    if (CURATED_LOGO_BY_SYMBOL[cleanSym]) {
      const bySym = CURATED_LOGO_BY_SYMBOL[cleanSym];
      if (!candidates.includes(bySym)) candidates.push(bySym);
    }
  }

  const activeUrl = candidates.find((url) => !failedUrls.includes(url)) ?? null;

  if (isOthersBucket) {
    return (
      <span
        aria-hidden="true"
        style={{ width: size, height: size }}
        className={`inline-flex shrink-0 items-center justify-center rounded-full border border-zinc-700/80 bg-zinc-800/80 text-zinc-400 ${className}`}
      >
        <span
          style={{ fontSize: Math.max(8, Math.round(size * 0.45)) }}
          className="font-mono leading-none font-bold tracking-tighter"
        >
          ••
        </span>
      </span>
    );
  }

  if (activeUrl) {
    return (
      <span
        aria-hidden="true"
        style={{ width: size, height: size }}
        className={`inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-white/10 bg-surface-2 ${className}`}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={activeUrl}
          alt=""
          width={size}
          height={size}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          draggable={false}
          onError={() =>
            setFailedUrls((prev) =>
              prev.includes(activeUrl) ? prev : [...prev, activeUrl]
            )
          }
          className="h-full w-full object-cover"
        />
      </span>
    );
  }

  const color = pickMonogramColor(symbol, fallbackColor);
  const monogram = symbol.replace(/[^A-Za-z0-9]/g, "").slice(0, 2).toUpperCase() || "?";

  return (
    <span
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        backgroundColor: `${color}1f`,
        borderColor: `${color}55`,
        color,
      }}
      className={`inline-flex shrink-0 items-center justify-center rounded-full border font-mono leading-none font-semibold select-none ${className}`}
    >
      <span style={{ fontSize: Math.max(8, Math.round(size * 0.42)) }}>
        {monogram}
      </span>
    </span>
  );
}

export interface CoinIconProps {
  symbol: string;
  mint?: string | null;
  imageUrl?: string | null;
  size?: number;
  pairSecondarySymbol?: string | null;
  pairSecondaryMint?: string | null;
  pairSecondaryImageUrl?: string | null;
  fallbackColor?: string;
  className?: string;
}

export function CoinIcon({
  symbol,
  mint,
  imageUrl,
  size = 20,
  pairSecondarySymbol,
  pairSecondaryMint,
  pairSecondaryImageUrl,
  fallbackColor,
  className = "",
}: CoinIconProps) {
  const isOthersMint = mint === "__others__";
  const parsed = parseCoinSymbolSpec(symbol, pairSecondarySymbol);
  const isOthers = isOthersMint || parsed.isOthersBucket;

  if (!isOthers && parsed.secondary) {
    const overlapPx = Math.max(4, Math.round(size * 0.3));
    return (
      <span
        aria-hidden="true"
        className={`inline-flex shrink-0 items-center ${className}`}
      >
        <SingleCoinCircle
          symbol={parsed.primary}
          mint={mint}
          imageUrl={imageUrl}
          size={size}
          fallbackColor={fallbackColor}
          className="relative z-10"
        />
        <span style={{ marginLeft: -overlapPx }} className="relative z-0 inline-flex">
          <SingleCoinCircle
            symbol={parsed.secondary}
            mint={pairSecondaryMint}
            imageUrl={pairSecondaryImageUrl}
            size={size}
            className="ring-1 ring-surface-0"
          />
        </span>
      </span>
    );
  }

  return (
    <SingleCoinCircle
      symbol={parsed.primary}
      mint={mint}
      imageUrl={imageUrl}
      size={size}
      fallbackColor={fallbackColor}
      isOthersBucket={isOthers}
      className={className}
    />
  );
}

export default CoinIcon;
