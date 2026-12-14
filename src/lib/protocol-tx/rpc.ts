import { supportsLargestAccounts } from "../market-risk/mint-rpc";
import { fetchWithCoinGeckoBudget } from "@/lib/coingecko-budget";
import { fetchWithJupiterKey } from "@/lib/jupiter-gateway";
import {
  Connection,
  PublicKey,
  type VersionedTransaction,
} from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { getCoinGeckoApiConfig } from "@/lib/coingecko";
import {
  extractInvokedProgramIdsFromLogs,
  extractInvokedProgramsFromLogs,
  isPublicDryRunBalanceShortageError,
  MAX_SIMULATION_LOG_LINES,
  resolveSolanaRpcCandidates,
  sanitizeRpcEndpointLabel,
  simulationEvidenceError,
  summarizeSimulationError,
} from "@/lib/jupiter-simulate";
import {
  JITOSOL_MINT,
  PROTOCOL_PROGRAM_IDS,
} from "@/lib/protocol-simulate";
import { setBoundedMap } from "@/lib/rate-limit";
import {
  fetchSolanaMintOnChainIntel,
  KNOWN_MINT_DECIMALS,
  SOL_MINT,
  USDC_MINT,
} from "@/lib/solana-onchain";
import type { ProtocolSimulationEvidence, TxBuildableProtocol } from "./types";

import { checkSigningWindow, type SigningWindow } from "@/lib/swap-rpc";
import { hasSigningWindow } from "@/lib/swap-intent";

const RPC_TIMEOUT_MS = 9_000;
const POOL_DISCOVERY_TIMEOUT_MS = 5_000;
const POOL_CACHE_TTL_MS = 5 * 60_000;
const SPOT_PRICE_CACHE_TTL_MS = 20_000;

export const USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
export const MSOL_MINT = "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So";
export const PYUSD_MINT = "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo";
export const JITO_STAKE_POOL_ADDRESS =
  "Jito4APyf642JPZPx3hGc6WWJ8zPKtRbRs4P815Awbb";
export const KAMINO_MAIN_MARKET_ADDRESS =
  "7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF";
export const KAMINO_MAIN_MARKET_ALT_ADDRESS =
  "284iwGtA9X9aLy3KsyV8uT2pXLARhYbiSi5SiM2g47M2";

export const USD_PEGGED_MINTS = new Set<string>([
  USDC_MINT,
  USDT_MINT,
  PYUSD_MINT,
  "USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA",
]);

/**
 * Curated canonical high-liquidity Mainnet CLMM/DLMM pools verified on Solana Mainnet.
 * Keys are sorted `${mintA}:${mintB}` under each DEX protocol.
 */
const CANONICAL_DEX_POOLS: Readonly<
  Record<"orca" | "raydium" | "meteora", Readonly<Record<string, string>>>
> = {
  orca: {
    [pairKey(SOL_MINT, USDC_MINT)]:
      "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
    [pairKey(SOL_MINT, JITOSOL_MINT)]:
      "Hp53XEtt4S8SvPCXarsLSdGfZBuUr5mMmZmX2DRNXQKp",
    [pairKey(SOL_MINT, USDT_MINT)]:
      "4GpUivZ2jvZqQ3vJRsoq5PwnYv6gdV9fJ9BzHT2JcRr7",
    [pairKey(JITOSOL_MINT, USDC_MINT)]:
      "5xfKkFmhzGWYMjU64fV6sR7b6xK9H4Q4L8E1zL9f2R8v",
  },
  raydium: {
    [pairKey(SOL_MINT, USDC_MINT)]:
      "3ucNos4NbumPLZNWztqGHNFFgkHeRMBQAVemeeomsUxv",
    [pairKey(SOL_MINT, USDT_MINT)]:
      "3nMFwZXwY1s1M5s8vYAHqd4wGs4iSxXE4LRoUMMYqEgF",
    [pairKey(SOL_MINT, JITOSOL_MINT)]:
      "GQsPr4RJk9AZkkfWHud7v4MtotcxhaYzZHdsMmgccRHT",
  },
  meteora: {
    [pairKey(SOL_MINT, USDC_MINT)]:
      "5rCf1DM8LjKTw4YqhnoLcngyZYeNnQqztScTogYHAS6",
    [pairKey(SOL_MINT, JITOSOL_MINT)]:
      "BoeMUkCLHchTD31HdXsbDExuZZfcUppSLpfnV3SRFqXX",
  },
};

const resolvedPoolCache = new Map<
  string,
  { address: string | null; expiresAt: number }
>();
const spotPriceCache = new Map<string, { price: number; expiresAt: number }>();
const decimalsCache = new Map<string, number>();
const dryRunTokenHolderCache = new Map<
  string,
  { owner: string | null; balanceUi: number; expiresAt: number }
>();

const DRY_RUN_HOLDER_CACHE_TTL_MS = 5 * 60_000;
const PUBLICNODE_MAX_MULTI_ACCOUNTS = 10;

/**
 * Strict post-compile signer invariant: verifies that EVERY required signer in
 * a compiled V0 `VersionedTransaction` (`staticAccountKeys[0..numRequiredSignatures-1]`)
 * belongs to `allowedSigners` and that no hidden/ephemeral server keypair snuck in.
 */
export function assertOnlyAllowedSigners(
  tx: VersionedTransaction,
  allowedSigners: PublicKey[],
  contextLabel: string
): void {
  const numRequired = tx.message.header.numRequiredSignatures;
  const requiredSigners = tx.message.staticAccountKeys.slice(0, numRequired);
  const allowedSet = new Set(allowedSigners.map((pk) => pk.toBase58()));

  if (numRequired < 1 || requiredSigners.length !== numRequired) {
    throw new Error(
      `[${contextLabel}] Invalid compiled transaction signer header (numRequiredSignatures=${numRequired})`
    );
  }

  const unexpected = requiredSigners.filter(
    (pk) => !allowedSet.has(pk.toBase58())
  );
  if (unexpected.length > 0) {
    throw new Error(
      `[${contextLabel}] Unexpected required signer(s) in compiled VersionedTransaction: ${unexpected
        .map((pk) => pk.toBase58())
        .join(", ")} (allowed: ${Array.from(allowedSet).join(", ")})`
    );
  }
}

export function pairKey(mintA: string, mintB: string): string {
  return mintA < mintB ? `${mintA}:${mintB}` : `${mintB}:${mintA}`;
}

export function sanitizeProtocolTxError(
  raw: unknown,
  fallback: string
): string {
  const msg =
    raw instanceof Error
      ? raw.message
      : typeof raw === "string"
        ? raw
        : "";
  if (!msg) return fallback;
  const firstLine = msg.split(/\r?\n/)[0]?.trim() ?? "";
  if (!firstLine) return fallback;
  if (
    /this operation was aborted|the operation was aborted|aborterror|timeout(?:error)?|timed?\s*out/i.test(
      firstLine
    )
  ) {
    return "Solana Mainnet RPC request timed out";
  }
  const scrubbed = firstLine
    .replace(/https?:\/\/[^\s"'<>]+/gi, (match) => {
      try {
        return new URL(match).hostname;
      } catch {
        return "[rpc-endpoint]";
      }
    })
    .replace(/wss?:\/\/[^\s"'<>]+/gi, "[ws-endpoint]")
    .replace(
      /(api[-_]?key|token|secret|auth|password)\s*[=:]\s*[^\s&;,]+/gi,
      "$1=[redacted]"
    )
    .replace(/\bat\s+\S+\s+\([^)]+\)/g, "")
    .trim();
  if (!scrubbed) return fallback;
  return scrubbed.length > 220 ? `${scrubbed.slice(0, 217)}...` : scrubbed;
}

export function getPrimaryRpcCandidates(): string[] {
  return resolveSolanaRpcCandidates(process.env.SOLANA_RPC_URL);
}

export function createMainnetConnection(rpcUrl?: string): {
  connection: Connection;
  rpcUrl: string;
  rpcLabel: string;
} {
  const candidates = getPrimaryRpcCandidates();
  const targetUrl =
    rpcUrl || candidates[0] || "https://api.mainnet-beta.solana.com";
  const connection = new Connection(targetUrl, {
    commitment: "processed",
    confirmTransactionInitialTimeout: 30_000,
  });

  // PublicNode enforces a 10-account limit on getMultipleAccounts; chunk transparently
  // so multi-account SDK loaders (Raydium, Orca, Meteora, portfolio scanners) succeed on failover.
  if (/publicnode\.com/i.test(targetUrl)) {
    const origMulti = connection.getMultipleAccountsInfo.bind(connection);
    connection.getMultipleAccountsInfo = (async (
      publicKeys: PublicKey[],
      commitmentOrConfig?: Parameters<Connection["getMultipleAccountsInfo"]>[1]
    ) => {
      if (publicKeys.length <= PUBLICNODE_MAX_MULTI_ACCOUNTS) {
        return origMulti(publicKeys, commitmentOrConfig);
      }
      const results: Awaited<ReturnType<Connection["getMultipleAccountsInfo"]>> =
        [];
      for (
        let i = 0;
        i < publicKeys.length;
        i += PUBLICNODE_MAX_MULTI_ACCOUNTS
      ) {
        const chunk = await origMulti(
          publicKeys.slice(i, i + PUBLICNODE_MAX_MULTI_ACCOUNTS),
          commitmentOrConfig
        );
        results.push(...chunk);
      }
      return results;
    }) as Connection["getMultipleAccountsInfo"];

    const origMultiCtx =
      connection.getMultipleAccountsInfoAndContext.bind(connection);
    connection.getMultipleAccountsInfoAndContext = (async (
      publicKeys: PublicKey[],
      commitmentOrConfig?: Parameters<
        Connection["getMultipleAccountsInfoAndContext"]
      >[1]
    ) => {
      if (publicKeys.length <= PUBLICNODE_MAX_MULTI_ACCOUNTS) {
        return origMultiCtx(publicKeys, commitmentOrConfig);
      }
      const values: Awaited<
        ReturnType<Connection["getMultipleAccountsInfoAndContext"]>
      >["value"] = [];
      let context = { slot: 0 };
      for (
        let i = 0;
        i < publicKeys.length;
        i += PUBLICNODE_MAX_MULTI_ACCOUNTS
      ) {
        const res = await origMultiCtx(
          publicKeys.slice(i, i + PUBLICNODE_MAX_MULTI_ACCOUNTS),
          commitmentOrConfig
        );
        context = res.context;
        values.push(...res.value);
      }
      return { context, value: values };
    }) as Connection["getMultipleAccountsInfoAndContext"];
  }

  return {
    connection,
    rpcUrl: targetUrl,
    rpcLabel: sanitizeRpcEndpointLabel(targetUrl),
  };
}

export async function withFailoverConnection<T>(
  fn: (ctx: {
    connection: Connection;
    rpcUrl: string;
    rpcLabel: string;
  }) => Promise<T>
): Promise<T> {
  const candidates = getPrimaryRpcCandidates();
  let lastErr: unknown = null;
  for (const rpcUrl of candidates) {
    const ctx = createMainnetConnection(rpcUrl);
    try {
      return await fn(ctx);
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isRetryableRpc =
        /429|403|502|503|504|timeout|timed?\s*out|fetch failed|ECONNRESET|ETIMEDOUT|aborted/i.test(
          msg
        );
      if (!isRetryableRpc) {
        throw err;
      }
    }
  }
  throw lastErr instanceof Error
    ? lastErr
    : new Error("All Solana Mainnet RPC endpoints failed");
}

/**
 * Checks whether a simulation failure on a public dry-run signer happened ONLY
 * because the public wallet lacked a specific token balance / ATA / existing
 * obligation (e.g. repay/withdraw or jitoSOL deposit) AFTER invoking the target
 * protocol BPF program. Never returns true for real wallet submissions!
 */
export function isExpectedPublicDryRunBalanceError(params: {
  dryRunMode: boolean;
  targetProgramInvoked: boolean;
  rpcErr: unknown;
  logs: ReadonlyArray<string>;
  errSummary: string | null;
}): boolean {
  if (!params.dryRunMode || !params.targetProgramInvoked) return false;
  if (!params.rpcErr) return false;

  const summary = params.errSummary ?? "";
  // Never soften genuine slippage / math / tick-array / stale-oracle failures
  if (
    /Slippage|6001\b|0x1771|6017\b|0x1781|6069\b|0x17b5|ReserveStale|6009\b|InvalidTick|TickArray/i.test(
      summary
    )
  ) {
    return false;
  }

  return isPublicDryRunBalanceShortageError({
    rpcErr: params.rpcErr, logs: params.logs, errSummary: params.errSummary,
  });
}

/**
 * Executes a real Solana Mainnet `simulateTransaction` RPC call on an exact
 * serialized `VersionedTransaction` (base64). Strictly extracts invoked BPF
 * programs from actual VM execution logs — NEVER fabricates `programsInvoked`.
 */
export async function simulateVersionedTxBase64(params: {
  txBase64: string;
  targetProgramId: string;
  dryRunMode?: boolean;
  signing?: SigningWindow;
  preferredRpcUrl?: string;
}): Promise<ProtocolSimulationEvidence> {
  const baseCandidates = getPrimaryRpcCandidates();
  const candidates = params.preferredRpcUrl
    ? [
        params.preferredRpcUrl,
        ...baseCandidates.filter((u) => u !== params.preferredRpcUrl),
      ]
    : baseCandidates;

  let lastErr = "Solana Mainnet simulateTransaction failed";
  let lastLabel =
    candidates.length > 0 ? sanitizeRpcEndpointLabel(candidates[0]) : "solana-rpc";

  for (const rpcUrl of candidates) {
    const rpcLabel = sanitizeRpcEndpointLabel(rpcUrl);
    lastLabel = rpcLabel;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), params.signing ? 4_000 : RPC_TIMEOUT_MS);
    try {
      const res = await fetch(rpcUrl, {
        method: "POST", redirect: "error",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "simulateTransaction",
          params: [
            params.txBase64,
            {
              encoding: "base64",
              sigVerify: false,
              replaceRecentBlockhash: !params.signing,
              commitment: "processed",
            },
          ],
        }),
        signal: controller.signal,
        cache: "no-store",
      });

      if (res.status === 429 || res.status === 403 || res.status >= 500 || !res.ok) {
        lastErr = `${rpcLabel} returned HTTP ${res.status}`;
        continue;
      }

      const json = (await res.json()) as {
        id?: unknown;
        jsonrpc?: unknown;
        result?: {
          context?: { slot?: number };
          value?: {
            err?: unknown;
            logs?: string[] | null;
            unitsConsumed?: number | null;
          };
        };
        error?: { code?: number; message?: string };
      };

      if (json.error) {
        lastErr = sanitizeProtocolTxError(
          json.error.message,
          `${rpcLabel} simulation RPC error`
        );
        // Retry another RPC only for transient RPC errors, otherwise return failure
        if (/rate|limit|busy|timeout|429|blockhash/i.test(lastErr)) {
          continue;
        }
        return {
          ok: false,
          rpcErr: json.error,
          errSummary: lastErr,
          slot: null,
          unitsConsumed: null,
          programsInvoked: [],
          logs: [],
          targetProgramId: params.targetProgramId,
          targetProgramInvoked: false,
          rpcEndpointLabel: rpcLabel,
        };
      }

      if (params.signing && (!json.result?.value || json.result.value.err === undefined ||
          json.id !== 1 || json.jsonrpc !== "2.0")) {
        lastErr = "Incomplete simulation RPC response";
        continue;
      }
      const value = json.result?.value;
      const slot =
        typeof json.result?.context?.slot === "number"
          ? json.result.context.slot
          : null;
      const unitsConsumed =
        typeof value?.unitsConsumed === "number" ? value.unitsConsumed : null;
      const rawLogs = Array.isArray(value?.logs) ? value.logs : [];
      const logs = rawLogs.slice(0, MAX_SIMULATION_LOG_LINES);
      const programsInvoked = extractInvokedProgramsFromLogs(rawLogs);
      const programIdsInvoked = extractInvokedProgramIdsFromLogs(rawLogs);
      const targetProgramInvoked = programIdsInvoked.includes(
        params.targetProgramId
      );
      const rpcErr = value?.err;
      let evidenceError = simulationEvidenceError(slot, rpcErr, targetProgramInvoked);
      let currentBlockHeight: number | undefined;
      if (params.signing && !evidenceError && rpcErr === null && slot !== null) {
        const window = await checkSigningWindow(rpcUrl, slot, params.signing, controller.signal);
        currentBlockHeight = window.height;
        evidenceError = window.error ?? (hasSigningWindow(params.signing.lastValidBlockHeight, window.height)
          ? null : "Swap blockhash expired or too close to expiry. Refresh the quote.");
      }
      const errSummary = evidenceError ?? summarizeSimulationError(rpcErr, rawLogs);

      const signerBalanceLimited = !evidenceError && isExpectedPublicDryRunBalanceError({
        dryRunMode: !params.signing && Boolean(params.dryRunMode),
        targetProgramInvoked,
        rpcErr,
        logs: rawLogs,
        errSummary,
      });

      // Strict verification invariant:
      // Must invoke the ACTUAL target protocol program ID in BPF VM logs!
      const ok =
        !evidenceError && (rpcErr === null || signerBalanceLimited);

      return {
        ok,
        rpcErr,
        errSummary,
        slot,
        unitsConsumed,
        programsInvoked,
        programIdsInvoked,
        logs,
        targetProgramId: params.targetProgramId,
        targetProgramInvoked,
        rpcEndpointLabel: rpcLabel,
        ...(currentBlockHeight !== undefined ? { currentBlockHeight } : {}),
        ...(signerBalanceLimited ? { signerBalanceLimited: true } : {}),
      };
    } catch (err) {
      lastErr = `${rpcLabel}: ${sanitizeProtocolTxError(err, "RPC error")}`;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    ok: false,
    rpcErr: lastErr,
    errSummary: lastErr,
    slot: null,
    unitsConsumed: null,
    programsInvoked: [],
    logs: [],
    targetProgramId: params.targetProgramId,
    targetProgramInvoked: false,
    rpcEndpointLabel: lastLabel,
  };
}

export async function resolveMintDecimalsOnChain(
  mint: string
): Promise<number> {
  if (mint === SOL_MINT || mint === JITOSOL_MINT || mint === MSOL_MINT) {
    return 9;
  }
  if (mint === USDC_MINT || mint === USDT_MINT || mint === PYUSD_MINT) {
    return 6;
  }
  const cached = decimalsCache.get(mint);
  if (typeof cached === "number") return cached;
  try {
    const intel = await fetchSolanaMintOnChainIntel(mint);
    if (
      intel.ok &&
      typeof intel.decimals === "number" &&
      intel.decimals >= 0 &&
      intel.decimals <= 18
    ) {
      setBoundedMap(decimalsCache, mint, intel.decimals, 200);
      return intel.decimals;
    }
  } catch {
    // Fall back only to verified static registry below; never guess 6 decimals!
  }
  const known = KNOWN_MINT_DECIMALS[mint];
  if (typeof known === "number") {
    return known;
  }
  throw new Error(
    `Unable to verify on-chain decimals for unlisted mint ${mint.slice(0, 8)}… — refusing unsafe 6-decimal fallback`
  );
}

/**
 * Fetches a live USD spot price for any Solana mint using Jupiter v1 quote vs USDC.
 */
export async function resolveLiveSpotPriceUsd(mint: string): Promise<number> {
  if (USD_PEGGED_MINTS.has(mint)) return 1;
  const cached = spotPriceCache.get(mint);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.price;
  }

  let decimals: number;
  try {
    decimals = await resolveMintDecimalsOnChain(mint);
  } catch {
    return 0;
  }
  const oneUnitRaw = BigInt(10) ** BigInt(Math.min(decimals, 9));
  const divisor = Number(oneUnitRaw) / 10 ** decimals;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5_500);
  try {
    const url = `https://api.jup.ag/swap/v1/quote?inputMint=${encodeURIComponent(
      mint
    )}&outputMint=${encodeURIComponent(USDC_MINT)}&amount=${oneUnitRaw.toString()}&slippageBps=50`;
    const res = await fetchWithJupiterKey(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: controller.signal,
      cache: "no-store",
    });
    if (res.ok) {
      const json = (await res.json()) as { outAmount?: string };
      if (json.outAmount && /^\d+$/.test(json.outAmount)) {
        const usdcOut = Number(json.outAmount) / 1e6;
        const price = divisor > 0 ? usdcOut / divisor : usdcOut;
        if (Number.isFinite(price) && price > 0) {
          setBoundedMap(
            spotPriceCache,
            mint,
            { price, expiresAt: Date.now() + SPOT_PRICE_CACHE_TTL_MS },
            150
          );
          return price;
        }
      }
    }
  } catch {
    // Try reverse quote USDC -> mint
  } finally {
    clearTimeout(timer);
  }

  // Fallback reverse quote: $100 USDC -> mint
  const revController = new AbortController();
  const revTimer = setTimeout(() => revController.abort(), 5_500);
  try {
    const url = `https://api.jup.ag/swap/v1/quote?inputMint=${encodeURIComponent(
      USDC_MINT
    )}&outputMint=${encodeURIComponent(mint)}&amount=100000000&slippageBps=50`;
    const res = await fetchWithJupiterKey(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: revController.signal,
      cache: "no-store",
    });
    if (res.ok) {
      const json = (await res.json()) as { outAmount?: string };
      if (json.outAmount && /^\d+$/.test(json.outAmount)) {
        const tokenOut = Number(json.outAmount) / 10 ** decimals;
        const price = tokenOut > 0 ? 100 / tokenOut : 0;
        if (Number.isFinite(price) && price > 0) {
          setBoundedMap(
            spotPriceCache,
            mint,
            { price, expiresAt: Date.now() + SPOT_PRICE_CACHE_TTL_MS },
            150
          );
          return price;
        }
      }
    }
  } catch {
    // Unable to resolve live spot price
  } finally {
    clearTimeout(revTimer);
  }

  return 0;
}

async function verifyPoolOwnerOnChain(
  connection: Connection,
  poolAddress: string,
  expectedProgramId: string
): Promise<boolean> {
  try {
    const pk = new PublicKey(poolAddress);
    const info = await connection.getAccountInfo(pk, "processed");
    return Boolean(info && info.owner.toBase58() === expectedProgramId);
  } catch {
    return false;
  }
}

function dexSlugMatchesProtocol(
  dexId: string,
  protocol: "orca" | "raydium" | "meteora"
): boolean {
  const lower = dexId.toLowerCase();
  if (protocol === "orca") return lower.includes("orca") || lower.includes("whirlpool");
  if (protocol === "raydium") return lower.includes("raydium") && lower.includes("clmm");
  return lower.includes("meteora") && lower.includes("dlmm");
}

/**
 * Resolves a REAL Solana Mainnet pool address strictly owned by the requested
 * CLMM/DLMM program (`whirLbMi...`, `CAMMCzo5...`, or `LBUZKhRx...`).
 * Returns null if no real on-chain pool owned by that DEX exists for the pair.
 */
export async function resolveVerifiedDexPoolAddress(params: {
  connection: Connection;
  protocol: "orca" | "raydium" | "meteora";
  tokenMintA: string;
  tokenMintB: string;
  hintPoolAddress?: string;
}): Promise<string | null> {
  const expectedProgramId = PROTOCOL_PROGRAM_IDS[params.protocol].programId;

  // 1. Verify caller-supplied pool hint on-chain first
  if (params.hintPoolAddress) {
    const valid = await verifyPoolOwnerOnChain(
      params.connection,
      params.hintPoolAddress,
      expectedProgramId
    );
    if (valid) return params.hintPoolAddress;
  }

  const key = `${params.protocol}:${pairKey(params.tokenMintA, params.tokenMintB)}`;
  const cached = resolvedPoolCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.address;
  }

  // 2. Check curated canonical Mainnet pools (verified on-chain!)
  const canonical = CANONICAL_DEX_POOLS[params.protocol][
    pairKey(params.tokenMintA, params.tokenMintB)
  ];
  if (canonical) {
    const valid = await verifyPoolOwnerOnChain(
      params.connection,
      canonical,
      expectedProgramId
    );
    if (valid) {
      setBoundedMap(
        resolvedPoolCache,
        key,
        { address: canonical, expiresAt: Date.now() + POOL_CACHE_TTL_MS },
        100
      );
      return canonical;
    }
  }

  // 3. Dynamic discovery via CoinGecko Pro Onchain / GeckoTerminal top pools for tokenMintA
  const searchMint =
    params.tokenMintA === USDC_MINT ? params.tokenMintB : params.tokenMintA;
  const counterMint =
    searchMint === params.tokenMintA ? params.tokenMintB : params.tokenMintA;

  const cgCfg = getCoinGeckoApiConfig();
  const path = `/networks/solana/tokens/${encodeURIComponent(searchMint)}/pools?page=1`;
  const endpoints: Array<{ url: string; headers: Record<string, string> }> = [];
  if (cgCfg.tierMode === "pro") {
    endpoints.push({
      url: `${cgCfg.onchainBaseUrl}${path}`,
      headers: cgCfg.onchainHeaders,
    });
  }
  endpoints.push({
    url: `https://api.geckoterminal.com/api/v2${path}`,
    headers: { Accept: "application/json;version=20230302" },
  });

  for (const endpoint of endpoints) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), POOL_DISCOVERY_TIMEOUT_MS);
    try {
      const res = await fetchWithCoinGeckoBudget(endpoint.url, {
        method: "GET",
        headers: endpoint.headers,
        signal: controller.signal,
        cache: "no-store",
      });
      if (!res.ok) continue;
      const json = (await res.json()) as {
        data?: Array<{
          attributes?: { address?: string };
          relationships?: {
            dex?: { data?: { id?: string } };
            base_token?: { data?: { id?: string } };
            quote_token?: { data?: { id?: string } };
          };
        }>;
      };
      const pools = Array.isArray(json.data) ? json.data : [];
      for (const item of pools) {
        const poolAddr = item.attributes?.address?.trim();
        const dexId = item.relationships?.dex?.data?.id ?? "";
        const baseId = (item.relationships?.base_token?.data?.id ?? "").replace(
          /^solana_/,
          ""
        );
        const quoteId = (
          item.relationships?.quote_token?.data?.id ?? ""
        ).replace(/^solana_/, "");
        if (!poolAddr || !dexSlugMatchesProtocol(dexId, params.protocol)) {
          continue;
        }
        const matchesPair =
          (baseId === searchMint && quoteId === counterMint) ||
          (baseId === counterMint && quoteId === searchMint);
        if (!matchesPair) continue;

        const onChainOk = await verifyPoolOwnerOnChain(
          params.connection,
          poolAddr,
          expectedProgramId
        );
        if (onChainOk) {
          setBoundedMap(
            resolvedPoolCache,
            key,
            { address: poolAddr, expiresAt: Date.now() + POOL_CACHE_TTL_MS },
            100
          );
          return poolAddr;
        }
      }
      break;
    } catch {
      // Try next endpoint
    } finally {
      clearTimeout(timer);
    }
  }

  return null;
}

export function buildSolscanProgramOrAccountUrl(
  protocol: TxBuildableProtocol,
  address?: string | null
): string {
  const target = address || PROTOCOL_PROGRAM_IDS[protocol].programId;
  return `https://solscan.io/account/${encodeURIComponent(target)}`;
}

/**
 * Looks up a real public Mainnet on-curve wallet holding `mint` (e.g. `jitoSOL`)
 * plus enough SOL for rent/fees, strictly for public `dryRunMode` simulations so
 * non-SOL/USDC collateral simulations can execute end-to-end with `err: null`.
 * NEVER called for real connected wallets (`dryRunMode === false`).
 */
export async function resolvePublicDryRunTokenHolder(
  mint: string,
  minUiAmount = 0.25
): Promise<{ owner: string; balanceUi: number } | null> {
  const cached = dryRunTokenHolderCache.get(mint);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.owner && cached.balanceUi >= minUiAmount
      ? { owner: cached.owner, balanceUi: cached.balanceUi }
      : null;
  }

  try {
    const mintPk = new PublicKey(mint);
    const found = await withFailoverConnection(async ({ connection, rpcUrl }) => {
      // Indexed reads are unavailable on the default public endpoints.
      try {
        const largest = supportsLargestAccounts(rpcUrl)
          ? await connection.getTokenLargestAccounts(mintPk, "processed") : null;
        const topAccounts = (largest?.value ?? [])
          .filter((entry) => Number(entry.uiAmountString ?? "0") >= minUiAmount)
          .slice(0, 10);
        if (topAccounts.length > 0) {
          const parsed = await connection.getMultipleParsedAccounts(
            topAccounts.map((t) => t.address),
            { commitment: "processed" }
          );
          for (let i = 0; i < parsed.value.length; i += 1) {
            const data = parsed.value[i]?.data as
              | { parsed?: { info?: { owner?: string } } }
              | undefined;
            const ownerStr = data?.parsed?.info?.owner;
            if (!ownerStr) continue;
            try {
              const ownerPk = new PublicKey(ownerStr);
              if (!PublicKey.isOnCurve(ownerPk.toBytes())) continue;
              const expectedAta = getAssociatedTokenAddressSync(mintPk, ownerPk);
              if (!expectedAta.equals(topAccounts[i].address)) continue;
              const solLamports = await connection.getBalance(
                ownerPk,
                "processed"
              );
              if (solLamports >= 100_000_000) {
                return {
                  owner: ownerStr,
                  balanceUi: Number(topAccounts[i].uiAmountString ?? "0"),
                };
              }
            } catch {
              // Skip off-curve or non-ATA holders
            }
          }
        }
      } catch {
        // Indexed RPC call may be restricted on some public nodes; try non-indexed fallback below
      }

      // 2. Fallback for jitoSOL on RPCs without `getTokenLargestAccounts`:
      // inspect recent public on-curve traders on the canonical Orca SOL/jitoSOL pool
      if (mint === JITOSOL_MINT) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 3_500);
        try {
          const res = await fetch(
            "https://api.geckoterminal.com/api/v2/networks/solana/pools/Hp53XEtt4S8SvPCXarsLSdGfZBuUr5mMmZmX2DRNXQKp/trades",
            {
              headers: { Accept: "application/json;version=20230302" },
              signal: controller.signal,
              cache: "no-store",
            }
          );
          if (res.ok) {
            const json = (await res.json()) as {
              data?: Array<{ attributes?: { tx_from_address?: string } }>;
            };
            const uniqueAddrs = Array.from(
              new Set(
                (json.data ?? [])
                  .map((t) => t.attributes?.tx_from_address?.trim())
                  .filter((a): a is string => Boolean(a))
              )
            );
            const candidates: Array<{
              addr: string;
              pk: PublicKey;
              ata: PublicKey;
            }> = [];
            for (const addr of uniqueAddrs) {
              try {
                const pk = new PublicKey(addr);
                if (!PublicKey.isOnCurve(pk.toBytes())) continue;
                candidates.push({
                  addr,
                  pk,
                  ata: getAssociatedTokenAddressSync(mintPk, pk),
                });
                if (candidates.length >= 20) break;
              } catch {
                // Skip invalid addresses
              }
            }

            for (let i = 0; i < candidates.length; i += 10) {
              const chunk = candidates.slice(i, i + 10);
              const parsed = await connection.getMultipleParsedAccounts(
                chunk.map((c) => c.ata),
                { commitment: "processed" }
              );
              for (let j = 0; j < chunk.length; j += 1) {
                const data = parsed.value[j]?.data as
                  | {
                      parsed?: {
                        info?: { tokenAmount?: { uiAmountString?: string } };
                      };
                    }
                  | undefined;
                const balUi = Number(
                  data?.parsed?.info?.tokenAmount?.uiAmountString ?? "0"
                );
                if (balUi >= minUiAmount) {
                  const solLamports = await connection.getBalance(
                    chunk[j].pk,
                    "processed"
                  );
                  if (solLamports >= 100_000_000) {
                    return { owner: chunk[j].addr, balanceUi: balUi };
                  }
                }
              }
            }
          }
        } catch {
          // Ignore optional public dry-run holder lookup failure
        } finally {
          clearTimeout(timer);
        }
      }

      return null;
    });

    setBoundedMap(
      dryRunTokenHolderCache,
      mint,
      {
        owner: found?.owner ?? null,
        balanceUi: found?.balanceUi ?? 0,
        expiresAt: Date.now() + DRY_RUN_HOLDER_CACHE_TTL_MS,
      },
      16
    );
    return found;
  } catch {
    return null;
  }
}
