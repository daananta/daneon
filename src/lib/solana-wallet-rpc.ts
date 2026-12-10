import { getCoinGeckoApiConfig } from "@/lib/coingecko";
import { resolveSolanaRpcCandidates } from "@/lib/jupiter-simulate";
import { fetchKaminoUserPositions } from "@/lib/protocol-tx/kamino";
import { fetchWalletClmmPositions } from "@/lib/protocol-tx/clmm";
import { setBoundedMap } from "@/lib/rate-limit";
import {
  SOL_MINT,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  USDC_MINT,
} from "@/lib/solana-onchain";
import type {
  SolanaWalletHolding,
  SolanaWalletPortfolio,
} from "@/lib/solana-wallet-client";

const WALLET_CACHE_TTL_MS = 30_000;
const RPC_TIMEOUT_MS = 6_000;
const PRICE_TIMEOUT_MS = 6_000;

interface KnownTokenMeta {
  symbol: string;
  name: string;
  decimals: number;
  logoUrl?: string;
  stableFallbackUsd?: number;
}

const KNOWN_SOLANA_TOKENS: Record<string, KnownTokenMeta> = {
  [SOL_MINT]: {
    symbol: "SOL",
    name: "Solana",
    decimals: 9,
    logoUrl:
      "https://coin-images.coingecko.com/coins/images/4128/small/solana.png",
  },
  [USDC_MINT]: {
    symbol: "USDC",
    name: "USD Coin",
    decimals: 6,
    logoUrl:
      "https://coin-images.coingecko.com/coins/images/6319/small/usdc.png",
    stableFallbackUsd: 1,
  },
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: {
    symbol: "USDT",
    name: "Tether USD",
    decimals: 6,
    logoUrl:
      "https://coin-images.coingecko.com/coins/images/325/small/Tether.png",
    stableFallbackUsd: 1,
  },
  JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: {
    symbol: "JUP",
    name: "Jupiter",
    decimals: 6,
    logoUrl:
      "https://coin-images.coingecko.com/coins/images/34188/small/jup.png",
  },
  "27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4": {
    symbol: "JLP",
    name: "Jupiter Perps LP",
    decimals: 6,
    logoUrl:
      "https://coin-images.coingecko.com/coins/images/33094/small/jlp.png",
  },
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: {
    symbol: "mSOL",
    name: "Marinade Staked SOL",
    decimals: 9,
    logoUrl:
      "https://coin-images.coingecko.com/coins/images/17752/small/mSOL.png",
  },
  J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: {
    symbol: "jitoSOL",
    name: "Jito Staked SOL",
    decimals: 9,
    logoUrl:
      "https://coin-images.coingecko.com/coins/images/28046/small/JitoSOL-200.png",
  },
  cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij: {
    symbol: "cbBTC",
    name: "Coinbase Wrapped BTC",
    decimals: 8,
    logoUrl:
      "https://coin-images.coingecko.com/coins/images/40143/small/cbbtc.webp",
  },
  "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs": {
    symbol: "WETH",
    name: "Wrapped Ether (Wormhole)",
    decimals: 8,
    logoUrl:
      "https://coin-images.coingecko.com/coins/images/2518/small/weth.png",
  },
  DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263: {
    symbol: "BONK",
    name: "Bonk",
    decimals: 5,
    logoUrl:
      "https://coin-images.coingecko.com/coins/images/28600/small/bonk.jpg",
  },
  EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm: {
    symbol: "WIF",
    name: "dogwifhat",
    decimals: 6,
    logoUrl:
      "https://coin-images.coingecko.com/coins/images/33566/small/dogwifhat.jpg",
  },
  "5GgRAEmv8ZxF2PR5hY72Qs5x1bnQ6UK2RbTPoqJ3wSwW": {
    symbol: "PAXG",
    name: "PAX Gold (Token-2022)",
    decimals: 6,
    logoUrl:
      "https://coin-images.coingecko.com/coins/images/9519/small/paxgold.png",
  },
  C6oFsE8nXRDThzrMEQ5SxaNFGKoyyfWDDVPw37JKvPTe: {
    symbol: "PAXG",
    name: "PAX Gold (Solana)",
    decimals: 8,
    logoUrl:
      "https://coin-images.coingecko.com/coins/images/9519/small/paxgold.png",
  },
  Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh: {
    symbol: "NVDAx",
    name: "NVIDIA xStock",
    decimals: 8,
  },
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo": {
    symbol: "PYUSD",
    name: "PayPal USD",
    decimals: 6,
    logoUrl:
      "https://coin-images.coingecko.com/coins/images/31212/small/PYUSD_Logo_%282%29.png",
    stableFallbackUsd: 1,
  },
  "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R": {
    symbol: "RAY",
    name: "Raydium",
    decimals: 6,
  },
  rndrizKT3MK1iimdxRdWabcF7Zg7AR5T4nud4EkHBof: {
    symbol: "RENDER",
    name: "Render",
    decimals: 8,
  },
  HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3: {
    symbol: "PYTH",
    name: "Pyth Network",
    decimals: 6,
  },
  orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE: {
    symbol: "ORCA",
    name: "Orca",
    decimals: 6,
  },
  KMNo3nJsBXfcpJTVhZcXLW7RmTwTt4GVFE7suUBo9sS: {
    symbol: "KMNO",
    name: "Kamino",
    decimals: 6,
  },
  DriFtupJYLTosbwoN8koMbEYSx54aFAVLddWsbksjwg7: {
    symbol: "DRIFT",
    name: "Drift Protocol",
    decimals: 6,
  },
  jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL: {
    symbol: "JTO",
    name: "Jito",
    decimals: 9,
  },
};

interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}

const portfolioCache = new Map<string, CacheEntry<SolanaWalletPortfolio>>();
const priceCache = new Map<string, CacheEntry<number>>();
const tokenMetaCache = new Map<
  string,
  CacheEntry<{ symbol: string; name: string; logoUrl: string | null }>
>();

function getSanitizedRpcHost(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "solana-mainnet-rpc";
  }
}

function getRpcCandidates(): string[] {
  return resolveSolanaRpcCandidates(process.env.SOLANA_RPC_URL);
}

interface JsonRpcResult<T> {
  ok: boolean;
  status: number;
  value: T | null;
  errorCode: number | null;
  errorMessage: string | null;
}

async function callSolanaRpc<T>(
  rpcUrl: string,
  method: string,
  params: unknown[]
): Promise<JsonRpcResult<T>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RPC_TIMEOUT_MS);
  try {
    const res = await fetch(rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: controller.signal,
      cache: "no-store",
    });

    const text = await res.text();
    let parsed: {
      result?: { value?: T };
      error?: { code?: number; message?: string };
    } | null = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      return {
        ok: false,
        status: res.status,
        value: null,
        errorCode: res.status,
        errorMessage: `Non-JSON RPC response (${res.status})`,
      };
    }

    if (parsed?.error) {
      return {
        ok: false,
        status: res.status,
        value: null,
        errorCode: parsed.error.code ?? res.status,
        errorMessage: parsed.error.message || "RPC error",
      };
    }
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        value: null,
        errorCode: res.status,
        errorMessage: `HTTP ${res.status}`,
      };
    }

    return {
      ok: true,
      status: res.status,
      value: (parsed?.result?.value ?? null) as T | null,
      errorCode: null,
      errorMessage: null,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      value: null,
      errorCode: null,
      errorMessage: err instanceof Error ? err.message : "RPC fetch failed",
    };
  } finally {
    clearTimeout(timer);
  }
}

interface RawParsedTokenAccount {
  account?: {
    data?: {
      parsed?: {
        info?: {
          mint?: string;
          tokenAmount?: {
            amount?: string;
            decimals?: number;
            uiAmount?: number | null;
            uiAmountString?: string;
          };
        };
      };
    };
  };
}

interface AggregatedMintBalance {
  mint: string;
  amount: number;
  decimals: number;
  tokenProgram: "spl-token" | "token-2022";
}

function parseTokenAccounts(
  accounts: RawParsedTokenAccount[] | null,
  tokenProgram: "spl-token" | "token-2022",
  agg: Map<string, AggregatedMintBalance>
): void {
  if (!Array.isArray(accounts)) return;
  for (const item of accounts) {
    const info = item?.account?.data?.parsed?.info;
    const mint = info?.mint?.trim();
    if (!mint) continue;
    const ta = info?.tokenAmount;
    const decimals =
      typeof ta?.decimals === "number" && Number.isFinite(ta.decimals)
        ? ta.decimals
        : 0;
    const uiAmount =
      typeof ta?.uiAmount === "number" && Number.isFinite(ta.uiAmount)
        ? ta.uiAmount
        : ta?.uiAmountString
          ? Number(ta.uiAmountString)
          : ta?.amount
            ? Number(ta.amount) / 10 ** decimals
            : 0;

    if (!Number.isFinite(uiAmount) || uiAmount <= 0) continue;

    const existing = agg.get(mint);
    if (existing) {
      existing.amount += uiAmount;
    } else {
      agg.set(mint, {
        mint,
        amount: uiAmount,
        decimals,
        tokenProgram,
      });
    }
  }
}

async function fetchJsonWithTimeout(
  url: string,
  headers: Record<string, string>
): Promise<unknown | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PRICE_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers,
      signal: controller.signal,
      cache: "no-store",
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchBatchTokenPricesUsd(
  mints: string[]
): Promise<Map<string, number>> {
  const prices = new Map<string, number>();
  const now = Date.now();
  const missing: string[] = [];

  for (const m of Array.from(new Set(mints))) {
    const cached = priceCache.get(m);
    if (cached && cached.expiresAt > now) {
      prices.set(m, cached.data);
    } else {
      missing.push(m);
    }
  }

  if (missing.length === 0) return prices;

  const cgCfg = getCoinGeckoApiConfig();
  const usePro = cgCfg.tierMode === "pro";
  const hasCoinsKey = cgCfg.tierMode === "pro" || cgCfg.tierMode === "demo";
  const batch = missing.slice(0, 30);

  // 1. CoinGecko Pro or Demo /simple/token_price/solana (supports batching on Pro & Demo!)
  if (hasCoinsKey) {
    const tokenPriceUrl = `${cgCfg.coinsBaseUrl}/simple/token_price/solana?contract_addresses=${encodeURIComponent(
      batch.join(",")
    )}&vs_currencies=usd`;
    const json = (await fetchJsonWithTimeout(
      tokenPriceUrl,
      cgCfg.coinsHeaders
    )) as Record<string, { usd?: number }> | null;

    if (json && typeof json === "object") {
      const lowerMap = new Map<string, number>();
      for (const [addr, rec] of Object.entries(json)) {
        const usd = Number(rec?.usd);
        if (Number.isFinite(usd) && usd > 0) {
          lowerMap.set(addr.toLowerCase(), usd);
        }
      }
      for (const m of batch) {
        const usd = lowerMap.get(m.toLowerCase());
        if (usd !== undefined) {
          prices.set(m, usd);
          setBoundedMap(priceCache, m, { data: usd, expiresAt: now + 45_000 });
        }
      }
    }
  }

  // 2. CoinGecko Pro Onchain or Public GeckoTerminal /simple/networks/solana/token_price for remaining mints
  const stillMissing = batch.filter((m) => !prices.has(m));
  if (stillMissing.length > 0) {
    const encoded = stillMissing.map((m) => encodeURIComponent(m)).join(",");
    const onchainJson = (usePro
      ? await fetchJsonWithTimeout(
          `${cgCfg.onchainBaseUrl}/simple/networks/solana/token_price/${encoded}`,
          cgCfg.onchainHeaders
        )
      : null) ??
      (await fetchJsonWithTimeout(
        `https://api.geckoterminal.com/api/v2/simple/networks/solana/token_price/${encoded}`,
        { Accept: "application/json;version=20230302" }
      ));

    const tokenPrices = (
      onchainJson as {
        data?: { attributes?: { token_prices?: Record<string, string | number> } };
      } | null
    )?.data?.attributes?.token_prices;

    if (tokenPrices && typeof tokenPrices === "object") {
      const lowerMap = new Map<string, number>();
      for (const [addr, rawUsd] of Object.entries(tokenPrices)) {
        const usd = Number(rawUsd);
        if (Number.isFinite(usd) && usd > 0) {
          lowerMap.set(addr.toLowerCase(), usd);
        }
      }
      for (const m of stillMissing) {
        const usd = lowerMap.get(m.toLowerCase());
        if (usd !== undefined) {
          prices.set(m, usd);
          setBoundedMap(priceCache, m, { data: usd, expiresAt: now + 45_000 });
        }
      }
    }
  }

  // 3. Stablecoin safety fallback ($1.00) if upstream price call was momentarily throttled
  for (const m of batch) {
    if (!prices.has(m) && KNOWN_SOLANA_TOKENS[m]?.stableFallbackUsd) {
      prices.set(m, KNOWN_SOLANA_TOKENS[m].stableFallbackUsd!);
    }
  }

  return prices;
}

async function fetchUnknownTokenMetadata(
  mints: string[]
): Promise<Map<string, { symbol: string; name: string; logoUrl: string | null }>> {
  const out = new Map<
    string,
    { symbol: string; name: string; logoUrl: string | null }
  >();
  const now = Date.now();
  const toFetch: string[] = [];

  for (const m of mints) {
    if (KNOWN_SOLANA_TOKENS[m]) continue;
    const cached = tokenMetaCache.get(m);
    if (cached && cached.expiresAt > now) {
      out.set(m, cached.data);
    } else {
      toFetch.push(m);
    }
  }

  if (toFetch.length === 0) return out;

  const cgCfg = getCoinGeckoApiConfig();
  const usePro = cgCfg.tierMode === "pro";
  const encoded = toFetch
    .slice(0, 12)
    .map((m) => encodeURIComponent(m))
    .join(",");

  const json = (usePro
    ? await fetchJsonWithTimeout(
        `${cgCfg.onchainBaseUrl}/networks/solana/tokens/multi/${encoded}`,
        cgCfg.onchainHeaders
      )
    : null) ??
    (await fetchJsonWithTimeout(
      `https://api.geckoterminal.com/api/v2/networks/solana/tokens/multi/${encoded}`,
      { Accept: "application/json;version=20230302" }
    ));

  const list = (
    json as {
      data?: Array<{
        attributes?: {
          address?: string;
          symbol?: string;
          name?: string;
          image_url?: string | null;
        };
      }>;
    } | null
  )?.data;

  if (Array.isArray(list)) {
    for (const item of list) {
      const a = item?.attributes;
      if (!a?.address) continue;
      const meta = {
        symbol: (a.symbol || a.address.slice(0, 4)).trim(),
        name: (a.name || a.symbol || a.address.slice(0, 8)).trim(),
        logoUrl: a.image_url || null,
      };
      out.set(a.address, meta);
      setBoundedMap(tokenMetaCache, a.address, { data: meta, expiresAt: now + 300_000 });
    }
  }

  return out;
}

export async function fetchSolanaWalletPortfolio(
  address: string
): Promise<SolanaWalletPortfolio> {
  const cleanAddr = address.trim();
  const cached = portfolioCache.get(cleanAddr);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  const candidates = getRpcCandidates();
  let usedRpcUrl = candidates[0] || "https://api.mainnet-beta.solana.com";
  let lamports = 0;
  let balanceOk = false;
  let splAccounts: RawParsedTokenAccount[] | null = null;
  let t22Accounts: RawParsedTokenAccount[] | null = null;
  let lastRpcError = "All Solana Mainnet RPC endpoints failed";

  for (const rpcUrl of candidates) {
    const [balRes, splRes, t22Res] = await Promise.all([
      callSolanaRpc<number>(rpcUrl, "getBalance", [cleanAddr]),
      callSolanaRpc<RawParsedTokenAccount[]>(rpcUrl, "getTokenAccountsByOwner", [
        cleanAddr,
        { programId: TOKEN_PROGRAM_ID },
        { encoding: "jsonParsed" },
      ]),
      callSolanaRpc<RawParsedTokenAccount[]>(rpcUrl, "getTokenAccountsByOwner", [
        cleanAddr,
        { programId: TOKEN_2022_PROGRAM_ID },
        { encoding: "jsonParsed" },
      ]),
    ]);

    const hitRateLimit =
      balRes.status === 429 ||
      balRes.errorCode === 429 ||
      splRes.status === 429 ||
      splRes.errorCode === 429;

    if (balRes.ok || splRes.ok || t22Res.ok) {
      usedRpcUrl = rpcUrl;
      if (balRes.ok && typeof balRes.value === "number") {
        lamports = Math.max(0, balRes.value);
        balanceOk = true;
      }
      if (splRes.ok) splAccounts = splRes.value;
      if (t22Res.ok) t22Accounts = t22Res.value;
      if (!hitRateLimit) break;
    } else {
      lastRpcError =
        balRes.errorMessage ||
        splRes.errorMessage ||
        t22Res.errorMessage ||
        lastRpcError;
    }
  }

  if (!balanceOk && splAccounts === null && t22Accounts === null) {
    throw new Error(
      `Solana Mainnet RPC unavailable across all endpoints (${lastRpcError})`
    );
  }

  const aggregated = new Map<string, AggregatedMintBalance>();
  parseTokenAccounts(splAccounts, "spl-token", aggregated);
  parseTokenAccounts(t22Accounts, "token-2022", aggregated);

  const solBalance = Number((lamports / 1e9).toFixed(6));
  const allEntries = Array.from(aggregated.values());
  const token2022Count = allEntries.filter(
    (e) => e.tokenProgram === "token-2022"
  ).length;
  const tokenCount = allEntries.length + (solBalance > 0 ? 1 : 0);

  // Select up to 30 candidate mints for batch USD pricing: ALWAYS include SOL + all known blue-chip mints first!
  const knownEntries = allEntries.filter((e) => Boolean(KNOWN_SOLANA_TOKENS[e.mint]));
  const unknownEntries = allEntries
    .filter((e) => !KNOWN_SOLANA_TOKENS[e.mint])
    .sort((a, b) => b.amount - a.amount);

  const mintsToPrice = Array.from(
    new Set([
      SOL_MINT,
      ...knownEntries.map((e) => e.mint),
      ...unknownEntries.slice(0, Math.max(0, 29 - knownEntries.length)).map((e) => e.mint),
    ])
  ).slice(0, 30);

  const priceMap = await fetchBatchTokenPricesUsd(mintsToPrice);
  const solPriceUsd = priceMap.get(SOL_MINT) ?? 0;

  const holdings: SolanaWalletHolding[] = [];

  if (solBalance > 0) {
    const solValueUsd = Number((solBalance * solPriceUsd).toFixed(2));
    holdings.push({
      mint: SOL_MINT,
      symbol: "SOL",
      name: "Solana",
      logoUrl: KNOWN_SOLANA_TOKENS[SOL_MINT].logoUrl ?? null,
      amount: solBalance,
      decimals: 9,
      priceUsd: Number(solPriceUsd.toFixed(4)),
      valueUsd: solValueUsd,
      tokenProgram: "native-sol",
    });
  }

  for (const entry of allEntries) {
    // Skip wrapped SOL if zero or combine neatly as separate wSOL SPL holding
    const known = KNOWN_SOLANA_TOKENS[entry.mint];
    const priceUsd = priceMap.get(entry.mint) ?? 0;
    const valueUsd = Number((entry.amount * priceUsd).toFixed(2));
    holdings.push({
      mint: entry.mint,
      symbol:
        entry.mint === SOL_MINT
          ? "wSOL"
          : known?.symbol ?? `${entry.mint.slice(0, 4)}…${entry.mint.slice(-3)}`,
      name:
        entry.mint === SOL_MINT
          ? "Wrapped SOL"
          : known?.name ?? "Solana Token",
      logoUrl: known?.logoUrl ?? null,
      amount: Number(entry.amount.toFixed(Math.min(entry.decimals, 6))),
      decimals: entry.decimals,
      priceUsd:
        priceUsd >= 1
          ? Number(priceUsd.toFixed(4))
          : Number(priceUsd.toPrecision(5)),
      valueUsd,
      tokenProgram: entry.tokenProgram,
    });
  }

  holdings.sort((a, b) => {
    if (b.valueUsd !== a.valueUsd) return b.valueUsd - a.valueUsd;
    return b.amount - a.amount;
  });

  const topHoldings = holdings.slice(0, 12);

  // Enrich any unknown mints that made the top 12 with real symbols/logos
  const unknownTopMints = topHoldings
    .filter(
      (h) => h.tokenProgram !== "native-sol" && !KNOWN_SOLANA_TOKENS[h.mint]
    )
    .map((h) => h.mint);

  if (unknownTopMints.length > 0) {
    const metaMap = await fetchUnknownTokenMetadata(unknownTopMints);
    for (const h of topHoldings) {
      const m = metaMap.get(h.mint);
      if (m) {
        h.symbol = m.symbol;
        h.name = m.name;
        h.logoUrl = m.logoUrl;
      }
    }
  }

  const totalValueUsd = Number(
    holdings.reduce((sum, h) => sum + h.valueUsd, 0).toFixed(2)
  );

  // Best-effort parallel on-chain DeFi scan (Kamino Lend + Orca/Raydium LP NFTs) with 3.5s cap
  const nftMints = allEntries
    .filter((e) => e.decimals === 0 && Math.abs(e.amount - 1) < 1e-9)
    .map((e) => e.mint);
  let defiPositions: SolanaWalletPortfolio["defiPositions"] = [];
  try {
    const withTimeout = <T,>(p: Promise<T>, fallback: T): Promise<T> =>
      Promise.race([
        p.catch(() => fallback),
        new Promise<T>((resolve) => setTimeout(() => resolve(fallback), 3_500)),
      ]);
    const [kaminoPos, clmmPos] = await Promise.all([
      withTimeout(fetchKaminoUserPositions(cleanAddr), []),
      withTimeout(fetchWalletClmmPositions(nftMints), []),
    ]);
    defiPositions = [...kaminoPos, ...clmmPos];
  } catch {
    defiPositions = [];
  }

  const portfolio: SolanaWalletPortfolio = {
    address: cleanAddr,
    solBalance,
    solPriceUsd: Number(solPriceUsd.toFixed(4)),
    totalValueUsd,
    tokenCount,
    token2022Count,
    holdings: topHoldings,
    defiPositions,
    rpcSource: getSanitizedRpcHost(usedRpcUrl),
    fetchedAt: new Date().toISOString(),
  };

  if (balanceOk || allEntries.length > 0) {
    setBoundedMap(portfolioCache, cleanAddr, {
      data: portfolio,
      expiresAt: Date.now() + WALLET_CACHE_TTL_MS,
    });
  }

  return portfolio;
}
