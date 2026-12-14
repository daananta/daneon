import { fetchWithCoinGeckoBudget } from "@/lib/coingecko-budget";
import { isValidSolanaPubkey } from "@/lib/solana-wallet-client";
import { positiveAtoms } from "@/lib/swap-intent";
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
  },
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: {
    symbol: "USDT",
    name: "Tether USD",
    decimals: 6,
    logoUrl:
      "https://coin-images.coingecko.com/coins/images/325/small/Tether.png",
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

async function callSolanaRpc<T>(rpcUrl: string, method: string, params: unknown[], minSlot: number) {
  const res = await fetch(rpcUrl, {
    method: "POST", redirect: "error",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(RPC_TIMEOUT_MS), cache: "no-store",
  });
  if (!res.ok) throw new Error("Balance RPC unavailable");
  const body = await res.json();
  const slot = body?.result?.context?.slot;
  if (body?.error || body?.id !== 1 || body.jsonrpc !== "2.0" ||
      !Number.isSafeInteger(slot) || slot < Math.max(1, minSlot) || body.result.value == null) {
    throw new Error("Incomplete or stale balance RPC response");
  }
  return { value: body.result.value as T, slot: slot as number };
}

interface RawParsedTokenAccount {
  pubkey: string;
  account: {
    owner: string;
    data: { parsed: { info: {
      mint: string;
      owner: string;
      tokenAmount: { amount: string; decimals: number };
    } } };
  };
}

interface AggregatedMintBalance {
  mint: string;
  atoms: bigint;
  decimals: number;
  tokenProgram: "spl-token" | "token-2022";
}

// Never mix partial replies from different nodes. A failed token request must
// not turn into an empty balance or get cached as the user's portfolio.
async function readBalanceSnapshot(rpcUrl: string, wallet: string, minSlot: number) {
  const context = { commitment: "confirmed", ...(minSlot ? { minContextSlot: minSlot } : {}) };
  const loadAccounts = (programId: string) => callSolanaRpc<RawParsedTokenAccount[]>(
    rpcUrl, "getTokenAccountsByOwner", [wallet, { programId }, { encoding: "jsonParsed", ...context }], minSlot,
  );
  const [sol, spl, token2022] = await Promise.all([
    callSolanaRpc<number>(rpcUrl, "getBalance", [wallet, context], minSlot),
    loadAccounts(TOKEN_PROGRAM_ID), loadAccounts(TOKEN_2022_PROGRAM_ID),
  ]);
  if (!Number.isSafeInteger(sol.value) || sol.value < 0) throw new Error("Invalid native SOL balance");
  const accounts = new Set<string>();
  const agg = new Map<string, AggregatedMintBalance>();
  for (const [result, programId, tokenProgram] of [
    [spl, TOKEN_PROGRAM_ID, "spl-token"], [token2022, TOKEN_2022_PROGRAM_ID, "token-2022"],
  ] as const) {
    if (!Array.isArray(result.value)) throw new Error("Missing token accounts");
    for (const row of result.value) {
      const info = row?.account?.data?.parsed?.info;
      const token = info?.tokenAmount;
      if (!isValidSolanaPubkey(row?.pubkey) || accounts.has(row.pubkey) || row.account.owner !== programId ||
          info?.owner !== wallet || !isValidSolanaPubkey(info.mint) || !token ||
          !Number.isInteger(token.decimals) || token.decimals < 0 || token.decimals > 255 ||
          (token.amount !== "0" && !positiveAtoms(token.amount))) throw new Error("Inconsistent token account");
      accounts.add(row.pubkey);
      const entry = agg.get(info.mint) ?? {
        mint: info.mint, atoms: BigInt(0), decimals: token.decimals, tokenProgram,
      };
      if (entry.tokenProgram !== tokenProgram || entry.decimals !== token.decimals) {
        throw new Error("Conflicting token metadata");
      }
      entry.atoms += BigInt(token.amount);
      agg.set(info.mint, entry);
    }
  }
  const allEntries = Array.from(agg.values()).filter(e => e.atoms > BigInt(0))
    .map(e => ({ ...e, amount: Number(e.atoms) / 10 ** e.decimals }));
  return {
    solBalance: sol.value / 1e9, solAtoms: String(sol.value), allEntries, rpcSource: getSanitizedRpcHost(rpcUrl),
    balanceSlot: Math.min(sol.slot, spl.slot, token2022.slot),
    fetchedAt: new Date().toISOString(),
  };
}

async function fetchJsonWithTimeout(
  url: string,
  headers: Record<string, string>
): Promise<unknown | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PRICE_TIMEOUT_MS);
  try {
    const res = await fetchWithCoinGeckoBudget(url, {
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
      const byMint = new Map<string, number>();
      for (const [addr, rec] of Object.entries(json)) {
        const usd = Number(rec?.usd);
        if (Number.isFinite(usd) && usd > 0) {
          byMint.set(addr, usd);
        }
      }
      for (const m of batch) {
        const usd = byMint.get(m);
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
      const byMint = new Map<string, number>();
      for (const [addr, rawUsd] of Object.entries(tokenPrices)) {
        const usd = Number(rawUsd);
        if (Number.isFinite(usd) && usd > 0) {
          byMint.set(addr, usd);
        }
      }
      for (const m of stillMissing) {
        const usd = byMint.get(m);
        if (usd !== undefined) {
          prices.set(m, usd);
          setBoundedMap(priceCache, m, { data: usd, expiresAt: now + 45_000 });
        }
      }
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
  address: string, minSlot = 0,
): Promise<SolanaWalletPortfolio> {
  const cleanAddr = address.trim();
  const cached = portfolioCache.get(cleanAddr);
  if (cached && cached.expiresAt > Date.now() && (cached.data.balanceSlot ?? 0) >= minSlot) {
    return cached.data;
  }

  let balances: Awaited<ReturnType<typeof readBalanceSnapshot>> | undefined;
  for (const endpoint of getRpcCandidates()) {
    try {
      balances = await readBalanceSnapshot(endpoint, cleanAddr, minSlot);
      break;
    } catch {
      // Retry the complete native, SPL and Token-2022 snapshot on another node.
    }
  }
  if (!balances) throw new Error("No complete Solana balance snapshot available. Retry shortly.");
  const { solBalance, solAtoms, allEntries, rpcSource, balanceSlot, fetchedAt } = balances;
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
    const solValueUsd = solBalance * solPriceUsd;
    holdings.push({
      mint: SOL_MINT,
      symbol: "SOL",
      name: "Solana",
      logoUrl: KNOWN_SOLANA_TOKENS[SOL_MINT].logoUrl ?? null,
      amount: solBalance, amountRaw: solAtoms,
      decimals: 9,
      priceUsd: solPriceUsd,
      valueUsd: solValueUsd,
      tokenProgram: "native-sol",
    });
  }

  for (const entry of allEntries) {
    // Skip wrapped SOL if zero or combine neatly as separate wSOL SPL holding
    const known = KNOWN_SOLANA_TOKENS[entry.mint];
    const priceUsd = priceMap.get(entry.mint) ?? 0;
    const valueUsd = entry.amount * priceUsd;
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
      amount: entry.amount,
      amountRaw: entry.atoms.toString(),
      decimals: entry.decimals,
      priceUsd,
      valueUsd,
      tokenProgram: entry.tokenProgram,
    });
  }

  holdings.sort((a, b) => {
    if (b.valueUsd !== a.valueUsd) return b.valueUsd - a.valueUsd;
    return b.amount - a.amount;
  });

  const topHoldings = holdings.slice(0, 12);
  const cash = holdings.find(h => h.mint === USDC_MINT);
  if (cash && !topHoldings.includes(cash)) topHoldings.push(cash);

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
  async function readPositions<T>(request: Promise<T>): Promise<T | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        request,
        new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 3500); }),
      ]);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
  const [kamino, clmm] = await Promise.all([
    readPositions(fetchKaminoUserPositions(cleanAddr)),
    readPositions(fetchWalletClmmPositions(nftMints)),
  ]);
  const defiPositions = [...kamino ?? [], ...clmm ?? []];
  const defiIncomplete = kamino === null || clmm === null || nftMints.length > 24 ||
    defiPositions.some(p => !Number.isFinite(p.valueUsd) || p.valueUsd === 0);

  const portfolio: SolanaWalletPortfolio = {
    address: cleanAddr,
    solBalance,
    solPriceUsd: Number(solPriceUsd.toFixed(4)),
    totalValueUsd,
    tokenCount,
    token2022Count,
    // The display list is bounded separately from the rows used for accounting.
    holdings: holdings.slice(0, 100),
    defiPositions, defiIncomplete,
    rpcSource, balanceSlot, fetchedAt,
    unpricedCount: holdings.filter(h => !priceMap.has(h.mint)).length,
  };

  if ((portfolioCache.get(cleanAddr)?.data.balanceSlot ?? 0) <= balanceSlot) {
    setBoundedMap(portfolioCache, cleanAddr, {
      data: portfolio,
      expiresAt: Date.parse(fetchedAt) + WALLET_CACHE_TTL_MS,
    });
  }

  return portfolio;
}
