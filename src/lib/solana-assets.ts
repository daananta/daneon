export const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const SOL_MINT = "So11111111111111111111111111111111111111112";

// The primary mint is explicit. Recognizing a second bridge never changes
// which mint a symbol-only request resolves to, or that mint's precision.
const primary = {
  USDC: [USDC_MINT, 6],
  USDT: ["Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", 6],
  USDS: ["USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA", 6],
  USDG: ["2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH", 6],
  EURC: ["HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr", 6],
  FDUSD: ["9zNQRsGLjNKwCUU5Gq5LR8beUCPzQMVMqKAi3SSZh54u", 6],
  USDY: ["A1KLoBrKBde8Ty9qtNQUtq3C2ortoC3u7twggz7sEto6", 6],
  SOL: [SOL_MINT, 9],
  JITOSOL: ["J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn", 9],
  MSOL: ["mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So", 9],
  BSOL: ["bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1", 9],
  INF: ["5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm", 9],
  JUPSOL: ["jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v", 9],
  DSOL: ["Dso1bDeDjCQxTrWHqUUi63oBvV7Mdm6WaobLbQ7gnPQ", 9],
  CBBTC: ["cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij", 8],
  WBTC: ["3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh", 8],
  WETH: ["7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs", 8],
  JUP: ["JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", 6],
  RAY: ["4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R", 6],
  ORCA: ["orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE", 6],
  JTO: ["jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL", 9],
  PYTH: ["HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3", 6],
  KMNO: ["KMNo3nJsBXfcpJTVhZcXLW7RmTwTt4GVFE7suUBo9sS", 6],
  DRIFT: ["DriFtupJYLTosbwoN8koMbEYSx54aFAVLddWsbksjwg7", 6],
  RENDER: ["rndrizKT3MK1iimdxRdWabcF7Zg7AR5T4nud4EkHBof", 8],
  PYUSD: ["2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo", 6],
  WIF: ["EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm", 6],
  BONK: ["DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", 5],
  POPCAT: ["7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr", 9],
  MEW: ["MEW1gQWJ3nEXg2qgERiKu7FAFj79PHvQVREQUzScPP5", 5],
  NVDAX: ["Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh", 8],
  TSLAX: ["XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB", 8],
  AAPLX: ["XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp", 8],
  MSFTX: ["XspzcW1PRtgf6Wj92HCiZdjzKCyFekVD8P5Ueh3dRMX", 8],
  GOOGLX: ["XsCPL9dNWBMvFtTmwcCA5v3xWPSMEBCszbQdiLLq6aN", 8],
  SPYX: ["XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W", 8],
  QQQX: ["Xs8S1uUs1zvS2p7iwtsG3b6fkhpvmwz4GYU3gWAmWHZ", 8],
  MSTRX: ["XsP7xzNPvEHS1m6qfanPUGjNmdnmsLKEoNAnHjdxxyZ", 8],
  PAXG: ["5GgRAEmv8ZxF2PR5hY72Qs5x1bnQ6UK2RbTPoqJ3wSwW", 6],
  JLP: ["27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4", 6],
  ZEC: ["A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS", 8],
  TRUMP: ["6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN", 6],
  PENGU: ["2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv", 6],
} as const;

const PAXG_WORMHOLE = "C6oFsE8nXRDThzrMEQ5SxaNFGKoyyfWDDVPw37JKvPTe";
const WBTC_SOLLET = "9n4nbM75f5Ui33ZbPYXn59EwSgE8CGsHtAeTH5YFeJ9E";
const bySymbol = { ...primary, WSOL: primary.SOL, ETH: primary.WETH };
export const KNOWN_SYMBOL_MINTS: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(bySymbol).map(([symbol, [mint]]) => [symbol, mint]),
);
export const KNOWN_MINT_DECIMALS: Readonly<Record<string, number>> = {
  ...Object.fromEntries(Object.values(primary)),
  [PAXG_WORMHOLE]: 8,
  [WBTC_SOLLET]: 6,
};
export const CANONICAL_SOLANA_MINTS: Readonly<Record<string, ReadonlySet<string>>> = {
  ...Object.fromEntries(Object.entries(KNOWN_SYMBOL_MINTS).map(([symbol, mint]) => [symbol, new Set([mint])])),
  PAXG: new Set([primary.PAXG[0], PAXG_WORMHOLE]),
  WBTC: new Set([primary.WBTC[0], WBTC_SOLLET]),
};

export const USDT_MINT = primary.USDT[0];
export const PYUSD_MINT = primary.PYUSD[0];
export const MSOL_MINT = primary.MSOL[0];
export const EURC_MINT = primary.EURC[0];
export const USDY_MINT = primary.USDY[0];
export const PAXG_SOLANA_MINT = primary.PAXG[0];
export const JITOSOL_SOLANA_MINT = primary.JITOSOL[0];
export const NVDAX_SOLANA_MINT = primary.NVDAX[0];

function mintsFor(symbols: Iterable<keyof typeof bySymbol>): ReadonlySet<string> {
  return new Set(Array.from(symbols, symbol => bySymbol[symbol][0]));
}

// Dollar parity is a pricing assumption, distinct from portfolio grouping.
const dollarPegs = ["USDC", "USDT", "PYUSD", "USDS", "USDG", "FDUSD"] as const;
export const USD_PEGGED_SYMBOLS: ReadonlySet<string> = new Set(dollarPegs);
export const USD_PEGGED_MINTS = mintsFor(dollarPegs);
export const NON_USD_FIAT_MINTS: ReadonlySet<string> = new Set([EURC_MINT]);

/** Exact closed ±0.005 USD peg band [0.995, 1.005], avoiding binary64 subtraction drift at 0.995. */
export function isWithinStablePeg(priceUsd: number): boolean {
  return Number.isFinite(priceUsd) && priceUsd >= 0.995 && priceUsd <= 1.005;
}
export const STABLE_PORTFOLIO_MINTS: ReadonlySet<string> = new Set([...USD_PEGGED_MINTS, ...NON_USD_FIAT_MINTS]);
export const STABLE_PORTFOLIO_SYMBOLS: ReadonlySet<string> = new Set([...USD_PEGGED_SYMBOLS, "EURC"]);

export const GOLD_RWA_MINTS = CANONICAL_SOLANA_MINTS.PAXG;
export const GOLD_RWA_SYMBOLS: ReadonlySet<string> = new Set(["PAXG", "XAUT", "XAUT0"]);
const equities = ["NVDAX", "TSLAX", "AAPLX", "MSFTX", "GOOGLX", "SPYX", "QQQX", "MSTRX"] as const;
export const EQUITY_RWA_MINTS = mintsFor(equities);
export const RWA_MINTS: ReadonlySet<string> = new Set([...GOLD_RWA_MINTS, ...EQUITY_RWA_MINTS, USDY_MINT]);
export const RWA_SYMBOLS: ReadonlySet<string> = new Set([
  ...GOLD_RWA_SYMBOLS, ...equities, "USDY", "AMZNX", "METAX", "CRCLX", "COINX", "OUSG", "ONDO", "GLDX",
]);
export const KNOWN_TOKEN_2022_MINTS: ReadonlySet<string> = new Set([
  PAXG_SOLANA_MINT, ...EQUITY_RWA_MINTS, PYUSD_MINT,
]);

const lstSymbols = ["JITOSOL", "MSOL", "BSOL", "INF", "JUPSOL", "DSOL"] as const;
export const NATIVE_SOLANA_LST_MINTS = mintsFor(lstSymbols);
export const LST_TO_UNDERLYING_MAP: Readonly<Record<string, string>> = Object.fromEntries(
  [...lstSymbols, "WSOL"].map(symbol => [symbol, "SOL"]),
);

// Authority exceptions have a narrower purpose than portfolio or pricing buckets.
export const REGULATED_RWA_MINTS: ReadonlySet<string> = new Set([...RWA_MINTS, PYUSD_MINT]);
export const REGULATED_STABLE_AND_RWA_MINTS: ReadonlySet<string> = new Set([
  ...USD_PEGGED_MINTS, ...NON_USD_FIAT_MINTS, ...REGULATED_RWA_MINTS,
]);
export const TRUSTED_BRIDGED_AND_LST_MINTS: ReadonlySet<string> = new Set([
  ...mintsFor(["ZEC", "CBBTC", "WETH", "JLP"]), ...CANONICAL_SOLANA_MINTS.WBTC, ...NATIVE_SOLANA_LST_MINTS,
]);
export const MAJOR_ECOSYSTEM_MINTS = mintsFor(["SOL", "JUP", "RAY", "ORCA", "JTO", "PYTH", "BONK", "WIF"]);
export const REGULATED_CUSTODY_FREEZE_MINTS: ReadonlySet<string> = new Set([
  ...REGULATED_STABLE_AND_RWA_MINTS, KNOWN_SYMBOL_MINTS.CBBTC, ...CANONICAL_SOLANA_MINTS.WBTC,
  JITOSOL_SOLANA_MINT, MSOL_MINT, KNOWN_SYMBOL_MINTS.BSOL,
]);

const HOMOGLYPH_MAP: Readonly<Record<string, string>> = {
  // Armenian
  Ս: "U",
  ս: "U",
  Օ: "O",
  օ: "O",
  Տ: "S",
  տ: "S",
  Հ: "H",
  // Cyrillic
  Ѕ: "S",
  ѕ: "S",
  Т: "T",
  т: "T",
  А: "A",
  а: "A",
  В: "B",
  в: "B",
  Е: "E",
  е: "E",
  К: "K",
  к: "K",
  М: "M",
  м: "M",
  Н: "H",
  н: "H",
  О: "O",
  о: "O",
  Р: "P",
  р: "P",
  С: "C",
  с: "C",
  Х: "X",
  х: "X",
  І: "I",
  і: "I",
  Ј: "J",
  ј: "J",
  У: "Y",
  у: "Y",
  // Greek
  Α: "A",
  α: "A",
  Β: "B",
  β: "B",
  Ε: "E",
  ε: "E",
  Ζ: "Z",
  ζ: "Z",
  Η: "H",
  η: "H",
  Ι: "I",
  ι: "I",
  Κ: "K",
  κ: "K",
  Μ: "M",
  μ: "M",
  Ν: "N",
  ν: "N",
  Ο: "O",
  ο: "O",
  Ρ: "P",
  ρ: "P",
  Τ: "T",
  τ: "T",
  Υ: "Y",
  υ: "Y",
  Χ: "X",
  χ: "X",
  // Cherokee
  Ꭰ: "D",
  Ꭺ: "A",
  Ᏼ: "B",
  Ꮯ: "C",
  Ꭼ: "E",
  Ꮋ: "H",
  Ꮖ: "I",
  Ꭻ: "J",
  Ꮶ: "K",
  Ꮇ: "M",
  Ꮲ: "P",
  Ꮪ: "S",
  Ꭲ: "T",
  Ꮩ: "V",
  Ꮃ: "W",
  Ꮓ: "Z",
  // Additional Cyrillic / Latin lookalikes & small-caps
  ӏ: "I",
  Ӏ: "I",
  ı: "I",
  ſ: "S",
  г: "R",
  п: "N",
  ᴀ: "A",
  ᴄ: "C",
  ᴅ: "D",
  ᴇ: "E",
  ɢ: "G",
  ʜ: "H",
  ɪ: "I",
  ᴊ: "J",
  ᴋ: "K",
  ʟ: "L",
  ᴍ: "M",
  ɴ: "N",
  ᴏ: "O",
  ᴘ: "P",
  ʀ: "R",
  ꜱ: "S",
  ᴛ: "T",
  ᴜ: "U",
  ᴠ: "V",
  ᴡ: "W",
  ʏ: "Y",
  ᴢ: "Z",
  // Lisu lookalikes (e.g. ꓢOL / ꓴSDT)
  ꓐ: "B",
  ꓒ: "P",
  ꓓ: "D",
  ꓔ: "T",
  ꓖ: "G",
  ꓗ: "K",
  ꓙ: "J",
  ꓚ: "C",
  ꓜ: "Z",
  ꓝ: "F",
  ꓟ: "M",
  ꓠ: "N",
  ꓡ: "L",
  ꓢ: "S",
  ꓣ: "R",
  ꓤ: "R",
  ꓥ: "V",
  ꓦ: "H",
  ꓧ: "H",
  ꓨ: "G",
  ꓪ: "W",
  ꓫ: "X",
  ꓬ: "Y",
  ꓮ: "A",
  ꓰ: "E",
  ꓲ: "I",
  ꓳ: "O",
  ꓴ: "U",
};

const ZERO_WIDTH_RE = /[\u200B-\u200D\u2060\uFEFF]/g;
const COMBINING_DIACRITICS_RE = /[\u0300-\u036f]/g;
// Confusable non-Latin scripts commonly abused to spoof ASCII tickers (Greek, Cyrillic, Armenian, Cherokee, Lisu)
const CONFUSABLE_SCRIPT_RE = /[\u0370-\u058F\u13A0-\u13FF\uA4D0-\uA4FF]/;

export function normalizeConfusableSymbol(raw: string): string {
  if (typeof raw !== "string") return "";
  const stripped = raw.replace(ZERO_WIDTH_RE, "");
  // NFKC collapses fullwidth/compatibility forms; NFD decomposes accented Latin (e.g. Ú -> U + combining acute)
  const decomposed = stripped.normalize("NFKC").normalize("NFD").replace(COMBINING_DIACRITICS_RE, "");
  let mapped = "";
  for (const ch of decomposed) {
    mapped += HOMOGLYPH_MAP[ch] ?? ch;
  }
  return mapped.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export interface TokenImpersonationResult {
  isHomograph: boolean;
  isFakeCanonical: boolean;
  normalizedSymbol: string;
  reasonVi?: string;
  reasonEn?: string;
}

const BRIDGED_SPOOF_STABLE_RE =
  /^(?:(?:TRC20|ERC20|BEP20|TON|BSC|OMNI|POLYGON|ARB|BASE|OP|AVAX)[-_ ]?(USDT|USDC|SOL|BTC|ETH)|(USDT|USDC|SOL)[-_ ](?:TRC20|ERC20|BEP20|TON|BSC|OMNI|POLYGON|ARB|BASE|OP|AVAX))$/i;

export function detectTokenImpersonation(
  symbol: string | null | undefined,
  mint: string | null | undefined,
): TokenImpersonationResult {
  const raw = typeof symbol === "string" ? symbol.trim() : "";
  const cleanMint = typeof mint === "string" ? mint.trim() : "";
  const normalizedSymbol = normalizeConfusableSymbol(raw);

  const nfkc = raw.normalize("NFKC");
  const nfd = nfkc.normalize("NFD");
  let hasConfusableChar =
    ZERO_WIDTH_RE.test(raw) ||
    COMBINING_DIACRITICS_RE.test(nfd) ||
    nfkc !== raw ||
    CONFUSABLE_SCRIPT_RE.test(nfkc);
  // Reset stateful global regex lastIndex after .test()
  ZERO_WIDTH_RE.lastIndex = 0;
  COMBINING_DIACRITICS_RE.lastIndex = 0;
  if (!hasConfusableChar) {
    for (const ch of nfkc) {
      if (Object.prototype.hasOwnProperty.call(HOMOGLYPH_MAP, ch)) {
        hasConfusableChar = true;
        break;
      }
    }
  }
  const isHomograph = hasConfusableChar && normalizedSymbol.length > 0;

  const bridgedMatch = BRIDGED_SPOOF_STABLE_RE.exec(nfkc.trim());
  const bridgedTarget = bridgedMatch
    ? (bridgedMatch[1] || bridgedMatch[2] || "").toUpperCase()
    : "";

  const canonicalKey = bridgedTarget || normalizedSymbol;
  const canonicalMints = canonicalKey
    ? CANONICAL_SOLANA_MINTS[canonicalKey]
    : undefined;
  const looksLikeRealMint = cleanMint.length >= 32;
  const isFakeCanonical = Boolean(
    canonicalMints &&
      (bridgedTarget.length > 0
        ? !canonicalMints.has(cleanMint)
        : looksLikeRealMint && !canonicalMints.has(cleanMint)),
  );

  if (isHomograph && isFakeCanonical) {
    return {
      isHomograph,
      isFakeCanonical,
      normalizedSymbol,
      reasonVi: `Ký hiệu "${raw}" dùng ký tự giả mạo (homograph) ${normalizedSymbol} với mint không chính chủ`,
      reasonEn: `Symbol "${raw}" spoofs canonical ${normalizedSymbol} via Unicode homoglyphs with a non-canonical mint`,
    };
  }
  if (isHomograph) {
    return {
      isHomograph,
      isFakeCanonical,
      normalizedSymbol,
      reasonVi: `Ký hiệu "${raw}" chứa ký tự Unicode giả mạo (homograph -> ${normalizedSymbol})`,
      reasonEn: `Symbol "${raw}" contains Unicode homoglyph spoofing characters (-> ${normalizedSymbol})`,
    };
  }
  if (isFakeCanonical) {
    return {
      isHomograph,
      isFakeCanonical,
      normalizedSymbol,
      reasonVi: `Token giả mạo ký hiệu ${normalizedSymbol} — địa chỉ mint không khớp bản chính chủ Solana`,
      reasonEn: `Impersonates canonical ${normalizedSymbol} — mint address does not match official Solana mint`,
    };
  }

  return {
    isHomograph: false,
    isFakeCanonical: false,
    normalizedSymbol,
  };
}
