import { comparePoolsActiveFirst } from "@/lib/coingecko";
import {
  AgentToolRunner,
  isTrustedPoolForBaseSymbol,
  selectBestPoolForSymbol,
} from "@/lib/genui/tools";
import { clmmVenue, matchesLpVenue } from "@/lib/market-risk/pool-fees";
import type { SolanaPool } from "@/lib/types";
import { sameOnChainAsset } from "./assets";
import { MissingMarketEvidence, stableMark } from "./formula-helpers";
import { matchesReplayPair, singleLpReplay } from "./lp-replay";
import type { StrategyIR } from "./schema";
import { extractRequiredAssets, isGoldRwaAsset, isStableAsset } from "./validator";

const MEME_SYMBOLS = new Set([
  "BONK",
  "WIF",
  "POPCAT",
  "PENGU",
  "FARTCOIN",
  "TRUMP",
  "BOME",
  "MEW",
  "PNUT",
  "AI16Z",
  "GOAT",
]);

function inferSearchPreset(symbol: string): "rwa" | "meme" | "top-solana" {
  const upper = symbol.trim().toUpperCase();
  if (isGoldRwaAsset(upper) || upper.endsWith("X")) return "rwa";
  if (MEME_SYMBOLS.has(upper)) return "meme";
  return "top-solana";
}

/**
 * Fetches live CoinGecko pools, Jupiter quotes, Solana RPC risk intel, and closed OHLCV
 * strictly for the exact assets declared inside a validated `StrategyIR` (0 Regex!).
 */
export async function fetchEvidenceForStrategyIR(params: {
  ir: StrategyIR;
  runner: AgentToolRunner;
  activePoolMeta: SolanaPool | null;
  activePoolAddress?: string;
  expectedPrimaryMint?: string;
  expectedVenue?: string;
  preferredLpDex?: "orca" | "raydium" | "meteora";
  bannedLpDexes?: ReadonlyArray<"orca" | "raydium" | "meteora">;
  replayDays?: number;
  resolvedBoardPools: SolanaPool[];
  signal?: AbortSignal;
}): Promise<SolanaPool | null> {
  const { ir, runner, activePoolMeta, resolvedBoardPools } = params;
  params.signal?.throwIfAborted();
  const req = extractRequiredAssets(ir);

  // Board pools are planning snapshots only. Signing must refresh mint and quote independently.
  const seedPool = (pool: SolanaPool | null) => {
    if (!pool || !pool.address || !isTrustedPoolForBaseSymbol(pool, pool.baseSymbol)) return;
    if (!runner.evidence.pools.some((p) => p.address === pool.address)) {
      runner.evidence.pools.push(pool);
    }
    if (pool.baseMint) {
      if (!runner.evidence.poolsByMint) runner.evidence.poolsByMint = {};
      if (!runner.evidence.poolsByMint[pool.baseMint]) {
        runner.evidence.poolsByMint[pool.baseMint] = pool;
      }
    }
  };
  seedPool(activePoolMeta);
  for (const p of resolvedBoardPools) seedPool(p);

  // The chart's address is an identity constraint. Never replace an unavailable
  // selected pool with a different market for the same ticker.
  const lp = singleLpReplay(ir);
  if (lp) {
    const missing = () => new MissingMarketEvidence(`${lp.baseAsset}/${lp.quoteAsset}`);
    if (params.activePoolAddress && params.activePoolAddress !== activePoolMeta?.address) throw missing();
    const matches = (p: SolanaPool) => isTrustedPoolForBaseSymbol(p, lp.baseAsset) && matchesReplayPair(p, lp);
    let selected = activePoolMeta;
    if (!selected) {
      await runner.searchCoinGeckoPools({ query: lp.baseAsset, preset: inferSearchPreset(lp.baseAsset) });
      const candidates = runner.evidence.pools.filter(matches);
      if (!candidates.length || new Set(candidates.map(p => p.baseMint)).size !== 1 ||
          new Set(candidates.map(p => p.quoteMint)).size !== 1) throw missing();
      selected = [...candidates].sort(comparePoolsActiveFirst)[0];
    }
    if (!matches(selected)) throw missing();
    runner.evidence.primaryPool = selected;
    runner.evidence.pools = [selected, ...runner.evidence.pools.filter(p => p.address !== selected.address)];
    await runner.loadLpReplay(selected, params.replayDays);
    return selected;
  }

  // 1. Multi-pool Crypto + RWA scan when maxLossUsd optimizer is active
  if (req.needsMultiPoolScan) {
    const capSymUpper = ir.capital.symbol.trim().toUpperCase();
    const capPoolHint =
      activePoolMeta && isTrustedPoolForBaseSymbol(activePoolMeta, capSymUpper)
        ? activePoolMeta
        : selectBestPoolForSymbol(runner.evidence.pools, capSymUpper);
    const isToken = ir.capital.denomination === "token" && !isStableAsset(capSymUpper);
    const estUsd = isToken ? ir.capital.amount * (capPoolHint?.priceUsd ?? 0)
      : ir.capital.amount * (ir.capital.denomination === "token" ? stableMark(capSymUpper, runner.evidence.pools).usd : 1);
    const effectivePreferredDex =
      params.preferredLpDex ?? (params.expectedVenue ? clmmVenue(params.expectedVenue) ?? undefined : undefined);
    const scan =
      estUsd > 0
        ? await runner.scanMultiPoolStrategies({
            capitalUsd: estUsd,
            preferredDex: effectivePreferredDex,
            bannedDexes: params.bannedLpDexes,
          })
        : null;
    if (scan?.primaryCrypto.pool) {
      const p = scan.primaryCrypto.pool;
      runner.evidence.primaryPool = p;
      seedPool(p);
      if (scan.goldRwa?.pool) seedPool(scan.goldRwa.pool);
      return p;
    }
    if (effectivePreferredDex || params.bannedLpDexes?.length) {
      throw new MissingMarketEvidence(
        effectivePreferredDex ? `SOL/USDC (${effectivePreferredDex})` : "SOL/USDC",
      );
    }
  }

  // 2. Fetch live CoinGecko pools for every required volatile/RWA asset in parallel
  const searched = new Set<string>();
  const searchSymbol = async (symbol: string) => {
    const key = symbol.toUpperCase();
    if (searched.has(key)) return;
    searched.add(key);
    await runner.searchCoinGeckoPools({ query: symbol, preset: inferSearchPreset(symbol) });
    params.signal?.throwIfAborted();
  };
  const resolveSymbolPool = async (symbol: string): Promise<SolanaPool | null> => {
    if (isStableAsset(symbol) && ir.mode !== "token-audit") return null;
    const isPrimaryTarget = sameOnChainAsset(symbol, req.primaryAsset);
    const mustMatchMint = isPrimaryTarget ? params.expectedPrimaryMint : undefined;
    const mustMatchVenue = isPrimaryTarget ? params.expectedVenue : undefined;
    const matchesTarget = (p: SolanaPool | null): p is SolanaPool =>
      Boolean(
        p &&
        isTrustedPoolForBaseSymbol(p, symbol) &&
        (!mustMatchMint || p.baseMint === mustMatchMint) &&
        (!mustMatchVenue || p.dexId === mustMatchVenue),
      );
    if (activePoolMeta && activePoolMeta.baseSymbol.toUpperCase() === symbol.toUpperCase() &&
        !matchesTarget(activePoolMeta)) throw new MissingMarketEvidence(symbol);
    const pinned = matchesTarget(activePoolMeta) ? activePoolMeta : null;
    const known = [...runner.evidence.pools, ...resolvedBoardPools].filter(matchesTarget);
    if (!pinned && new Set(known.map(p => p.baseMint)).size > 1) throw new AmbiguousMint(symbol);
    const existing = pinned ?? selectBestPoolForSymbol(known, symbol);
    if (existing) {
      seedPool(existing);
      return existing;
    }
    if (mustMatchMint && params.activePoolAddress) {
      // Refreshing a pinned pool must never substitute a different pool/mint by ticker search.
      throw new MissingMarketEvidence(symbol);
    }
    await searchSymbol(symbol);
    const matches = runner.evidence.pools.filter(matchesTarget);
    if (new Set(matches.map(p => p.baseMint)).size > 1) throw new AmbiguousMint(symbol);
    const found = selectBestPoolForSymbol(matches, symbol);
    if (found) seedPool(found);
    return found;
  };

  const resolvedPools = await Promise.all(req.poolSymbols.map(resolveSymbolPool));
  params.signal?.throwIfAborted();
  // A pinned price anchor may have the right mint but belong to another LP venue.
  for (const leg of ir.legs) {
    if (leg.kind !== "clmm-lp" || leg.dex === "model") continue;
    if (!runner.evidence.pools.some(p => isTrustedPoolForBaseSymbol(p, leg.baseAsset) &&
        sameOnChainAsset(p.quoteSymbol, leg.quoteAsset) &&
        (clmmVenue(p.dexId) === leg.dex || matchesLpVenue(p.dexId, leg.dex)) &&
        (clmmVenue(p.dexId) === leg.dex))) {
      await searchSymbol(leg.baseAsset);
    }
  }
  const primaryPool =
    resolvedPools.find((p) => p && isTrustedPoolForBaseSymbol(p, req.primaryAsset)) ??
    null;

  if (!primaryPool && (ir.mode === "token-audit" || ir.mode === "whale")) throw new MissingMarketEvidence(req.primaryAsset);
  if (primaryPool) {
    runner.evidence.primaryPool = primaryPool;
    runner.evidence.pools = [
      primaryPool,
      ...runner.evidence.pools.filter((p) => p.address !== primaryPool.address),
    ];
  }

  // 3. Compute exact USD notional for Jupiter quote / volatility sizing (respecting capital.symbol!)
  const capitalPool =
    ir.capital.denomination === "token" && !isStableAsset(ir.capital.symbol)
      ? resolvedPools.find((p) => p && isTrustedPoolForBaseSymbol(p, ir.capital.symbol)) ??
        selectBestPoolForSymbol(runner.evidence.pools, ir.capital.symbol)
      : null;
  const capitalUsd = ir.capital.denomination !== "token" ? ir.capital.amount : ir.capital.amount *
    (isStableAsset(ir.capital.symbol) ? stableMark(ir.capital.symbol, runner.evidence.pools).usd : capitalPool?.priceUsd ?? 0);
  if (!(capitalUsd > 0)) throw new MissingMarketEvidence(ir.capital.symbol);

  // 4. Fetch on-chain risk audit, live Jupiter quote, and real 90d OHLCV in parallel as needed
  if (primaryPool) {
    const tasks: Array<Promise<unknown>> = [];
    if (req.needsRiskAudit) {
      tasks.push(
        runner.inspectTokenAndOnChainRisk({
          mint: primaryPool.baseMint,
          poolAddress: primaryPool.address,
          symbol: primaryPool.baseSymbol,
        }),
      );
    }
    if (req.needsJupiterQuote && capitalUsd > 0 && ir.capital.symbol.toUpperCase() === "USDC") {
      tasks.push(
        runner.checkJupiterExecution({
          outputMint: primaryPool.baseMint,
          // Legacy API name. This parameter is a USDC quantity for ExactIn.
          amountUsd: ir.capital.amount,
          poolReserveUsd: primaryPool.reserveUsd,
          feeBps: primaryPool.feeTierBps ?? undefined,
        }),
      );
    }
    if (req.needsOhlcv90d) {
      tasks.push(
        runner.analyzeOhlcvVolatility90d({
          poolAddress: primaryPool.address,
          spotPrice: primaryPool.priceUsd,
          capitalUsd,
        }),
      );
    }
    if (tasks.length > 0) {
      await Promise.allSettled(tasks);
      params.signal?.throwIfAborted();
    }
  }

  return primaryPool;
}

export class AmbiguousMint extends MissingMarketEvidence {
  override describe(vi: boolean) {
    return vi
      ? "Có nhiều mint cùng mã " + this.asset + ". Hãy kiểm tra mint và mở đúng pool trước khi phân tích."
      : "Multiple mints share " + this.asset + ". Verify the mint and open its pool before continuing.";
  }
}
