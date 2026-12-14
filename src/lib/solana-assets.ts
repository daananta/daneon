export const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const SOL_MINT = "So11111111111111111111111111111111111111112";

export const KNOWN_MINT_DECIMALS: Readonly<Record<string, number>> = {
  [USDC_MINT]: 6,
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 6, // USDT
  USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA: 6, // USDS
  "2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH": 6, // USDG
  HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr: 6, // EURC
  "9zNQRsGLjNKwCUU5Gq5LR8beUCPzQMVMqKAi3SSZh54u": 6, // FDUSD
  A1KLoBrKBde8Ty9qtNQUtq3C2ortoC3u7twggz7sEto6: 6, // USDY (Ondo)
  [SOL_MINT]: 9,
  J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: 9, // JitoSOL
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: 9, // mSOL
  bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1: 9, // bSOL
  "5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm": 9, // INF (Sanctum Infinity)
  jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v: 9, // jupSOL (Jupiter Staked SOL)
  Dso1bDeDjCQxTrWHqUUi63oBvV7Mdm6WaobLbQ7gnPQ: 9, // dSOL (Drift Staked SOL)
  cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij: 8, // cbBTC
  "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh": 8, // WBTC (Wormhole)
  "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs": 8, // WETH
  JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: 6, // JUP
  "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R": 6, // RAY
  orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE: 6, // ORCA
  jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL: 9, // JTO
  HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3: 6, // PYTH
  KMNo3nJsBXfcpJTVhZcXLW7RmTwTt4GVFE7suUBo9sS: 6, // KMNO
  DriFtupJYLTosbwoN8koMbEYSx54aFAVLddWsbksjwg7: 6, // DRIFT
  rndrizKT3MK1iimdxRdWabcF7Zg7AR5T4nud4EkHBof: 8, // RENDER
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo": 6, // PYUSD
  EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm: 6, // WIF
  DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263: 5, // BONK
  "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr": 9, // POPCAT
  MEW1gQWJ3nEXg2qgERiKu7FAFj79PHvQVREQUzScPP5: 5, // MEW
  Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh: 8, // NVDAx
  XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB: 8, // TSLAx
  XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp: 8, // AAPLx
  XspzcW1PRtgf6Wj92HCiZdjzKCyFekVD8P5Ueh3dRMX: 8, // MSFTx
  XsCPL9dNWBMvFtTmwcCA5v3xWPSMEBCszbQdiLLq6aN: 8, // GOOGLx
  XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W: 8, // SPYx
  Xs8S1uUs1zvS2p7iwtsG3b6fkhpvmwz4GYU3gWAmWHZ: 8, // QQQx
  XsP7xzNPvEHS1m6qfanPUGjNmdnmsLKEoNAnHjdxxyZ: 8, // MSTRx
  "5GgRAEmv8ZxF2PR5hY72Qs5x1bnQ6UK2RbTPoqJ3wSwW": 6, // PAXG (Token-2022, 6 decimals on-chain)
  C6oFsE8nXRDThzrMEQ5SxaNFGKoyyfWDDVPw37JKvPTe: 8, // PAXG Wormhole
  "27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4": 6, // JLP
  A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS: 8, // ZEC (OmniBridge wrapped Zcash)
};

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

export const CANONICAL_SOLANA_MINTS: Readonly<Record<string, ReadonlySet<string>>> = {
  SOL: new Set([SOL_MINT]),
  WSOL: new Set([SOL_MINT]),
  USDC: new Set([USDC_MINT]),
  USDT: new Set(["Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"]),
  USDS: new Set(["USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA"]),
  CBBTC: new Set(["cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij"]),
  WBTC: new Set([
    "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh",
    "9n4nbM75f5Ui33ZbPYXn59EwSgE8CGsHtAeTH5YFeJ9E",
  ]),
  WETH: new Set(["7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs"]),
  ZEC: new Set(["A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS"]),
  JUP: new Set(["JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN"]),
  PYUSD: new Set(["2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo"]),
  PAXG: new Set([
    "C6oFsE8nXRDThzrMEQ5SxaNFGKoyyfWDDVPw37JKvPTe",
    "5GgRAEmv8ZxF2PR5hY72Qs5x1bnQ6UK2RbTPoqJ3wSwW",
  ]),
  NVDAX: new Set(["Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh"]),
  TSLAX: new Set(["XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB"]),
  AAPLX: new Set(["XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp"]),
  MSFTX: new Set(["XspzcW1PRtgf6Wj92HCiZdjzKCyFekVD8P5Ueh3dRMX"]),
  SPYX: new Set(["XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W"]),
  QQQX: new Set(["Xs8S1uUs1zvS2p7iwtsG3b6fkhpvmwz4GYU3gWAmWHZ"]),
  BONK: new Set(["DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"]),
  WIF: new Set(["EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm"]),
  RAY: new Set(["4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R"]),
  ORCA: new Set(["orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE"]),
  JTO: new Set(["jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL"]),
  PYTH: new Set(["HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3"]),
  JITOSOL: new Set(["J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn"]),
  MSOL: new Set(["mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So"]),
  BSOL: new Set(["bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1"]),
  INF: new Set(["5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm"]),
  JUPSOL: new Set(["jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v"]),
  DSOL: new Set(["Dso1bDeDjCQxTrWHqUUi63oBvV7Mdm6WaobLbQ7gnPQ"]),
  JLP: new Set(["27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4"]),
};

export const REGULATED_RWA_MINTS: ReadonlySet<string> = new Set([
  "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh", // NVDAx
  "5GgRAEmv8ZxF2PR5hY72Qs5x1bnQ6UK2RbTPoqJ3wSwW", // PAXG (Token-2022)
  "C6oFsE8nXRDThzrMEQ5SxaNFGKoyyfWDDVPw37JKvPTe", // PAXG (Wormhole)
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo", // PYUSD
  "A1KLoBrKBde8Ty9qtNQUtq3C2ortoC3u7twggz7sEto6", // USDY (Ondo Treasury RWA)
  "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB", // TSLAx
  "XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp", // AAPLx
  "XspzcW1PRtgf6Wj92HCiZdjzKCyFekVD8P5Ueh3dRMX", // MSFTx
  "XsCPL9dNWBMvFtTmwcCA5v3xWPSMEBCszbQdiLLq6aN", // GOOGLx
  "XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W", // SPYx
  "Xs8S1uUs1zvS2p7iwtsG3b6fkhpvmwz4GYU3gWAmWHZ", // QQQx
  "XsP7xzNPvEHS1m6qfanPUGjNmdnmsLKEoNAnHjdxxyZ", // MSTRx
]);

export const REGULATED_STABLE_AND_RWA_MINTS: ReadonlySet<string> = new Set([
  USDC_MINT,
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
  "USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA", // USDS
  "2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH", // USDG (Paxos)
  "HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr", // EURC (Circle)
  "9zNQRsGLjNKwCUU5Gq5LR8beUCPzQMVMqKAi3SSZh54u", // FDUSD (First Digital)
  ...REGULATED_RWA_MINTS,
]);

export const NATIVE_SOLANA_LST_MINTS: ReadonlySet<string> = new Set([
  "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn", // jitoSOL
  "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So", // mSOL
  "bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1", // bSOL
  "5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm", // INF (Sanctum Infinity)
  "jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v", // jupSOL (Jupiter Staked SOL)
  "Dso1bDeDjCQxTrWHqUUi63oBvV7Mdm6WaobLbQ7gnPQ", // dSOL (Drift Staked SOL)
]);

export const TRUSTED_BRIDGED_AND_LST_MINTS: ReadonlySet<string> = new Set([
  "A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS", // ZEC (OmniBridge)
  "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij", // cbBTC
  "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh", // WBTC (Wormhole)
  "9n4nbM75f5Ui33ZbPYXn59EwSgE8CGsHtAeTH5YFeJ9E", // WBTC (Sollet)
  "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs", // WETH (Wormhole)
  ...NATIVE_SOLANA_LST_MINTS,
  "27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4", // JLP
]);

export const MAJOR_ECOSYSTEM_MINTS: ReadonlySet<string> = new Set([
  SOL_MINT,
  "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", // JUP
  "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R", // RAY
  "orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE", // ORCA
  "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL", // JTO
  "HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3", // PYTH
  "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", // BONK
  "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm", // WIF
]);

export const REGULATED_CUSTODY_FREEZE_MINTS: ReadonlySet<string> = new Set([
  ...REGULATED_STABLE_AND_RWA_MINTS,
  "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij", // cbBTC (Coinbase regulated institutional custody)
  "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh", // WBTC (BitGo / Wormhole institutional custody)
  "9n4nbM75f5Ui33ZbPYXn59EwSgE8CGsHtAeTH5YFeJ9E", // WBTC (Sollet)
  "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn", // jitoSOL
  "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So", // mSOL
  "bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1", // bSOL
]);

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
