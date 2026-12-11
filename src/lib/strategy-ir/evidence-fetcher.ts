import {
  AgentToolRunner,
  isTrustedPoolForBaseSymbol,
  selectBestPoolForSymbol,
} from "@/lib/genui/tools";
import type { SolanaPool } from "@/lib/types";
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
 * Fetches live CoinGecko pools, Jupiter quotes, Solana RPC risk intel, and real 90d OHLCV
 * strictly for the exact assets declared inside a validated `StrategyIR` (0 Regex!).
 */
export async function fetchEvidenceForStrategyIR(params: {
  ir: StrategyIR;
  runner: AgentToolRunner;
  activePoolMeta: SolanaPool | null;
  resolvedBoardPools: SolanaPool[];
}): Promise<SolanaPool | null> {
  const { ir, runner, activePoolMeta, resolvedBoardPools } = params;
  const req = extractRequiredAssets(ir);

  // Seed trusted board pools into runner evidence
  const seedPool = (pool: SolanaPool | null) => {
    if (!pool || !pool.address) return;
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

  // 1. Multi-pool Crypto + RWA scan when maxLossUsd optimizer is active
  if (req.needsMultiPoolScan) {
    const capSymUpper = ir.capital.symbol.trim().toUpperCase();
    const capPoolHint =
      activePoolMeta && isTrustedPoolForBaseSymbol(activePoolMeta, capSymUpper)
        ? activePoolMeta
        : selectBestPoolForSymbol(runner.evidence.pools, capSymUpper);
    const estUsd =
      ir.capital.denomination === "token" && !isStableAsset(capSymUpper)
        ? ir.capital.amount * (capPoolHint?.priceUsd ?? (capSymUpper === "PAXG" ? 3_000 : 150))
        : ir.capital.amount;
    const capUsd = estUsd >= 500 ? Math.round(estUsd) : 3_000;
    const scan = await runner.scanMultiPoolStrategies({ capitalUsd: capUsd });
    if (scan?.primaryCrypto.pool) {
      const p = scan.primaryCrypto.pool;
      runner.evidence.primaryPool = p;
      seedPool(p);
      if (scan.goldRwa?.pool) seedPool(scan.goldRwa.pool);
      return p;
    }
  }

  // 2. Fetch live CoinGecko pools for every required volatile/RWA asset in parallel
  const resolveSymbolPool = async (symbol: string): Promise<SolanaPool | null> => {
    if (isStableAsset(symbol)) return null;
    const existing =
      (activePoolMeta && isTrustedPoolForBaseSymbol(activePoolMeta, symbol)
        ? activePoolMeta
        : null) ??
      selectBestPoolForSymbol(runner.evidence.pools, symbol) ??
      selectBestPoolForSymbol(resolvedBoardPools, symbol);
    if (existing) {
      seedPool(existing);
      return existing;
    }
    await runner.searchCoinGeckoPools({
      query: symbol,
      preset: inferSearchPreset(symbol),
    });
    const found = selectBestPoolForSymbol(runner.evidence.pools, symbol);
    if (found) seedPool(found);
    return found;
  };

  const resolvedPools = await Promise.all(req.poolSymbols.map(resolveSymbolPool));
  const primaryPool =
    resolvedPools.find((p) => p && isTrustedPoolForBaseSymbol(p, req.primaryAsset)) ??
    resolvedPools.find((p): p is SolanaPool => p !== null) ??
    activePoolMeta ??
    null;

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
        selectBestPoolForSymbol(runner.evidence.pools, ir.capital.symbol) ??
        primaryPool
      : null;
  const capitalUsd =
    ir.capital.denomination === "token" && capitalPool && !isStableAsset(ir.capital.symbol)
      ? Math.round(ir.capital.amount * capitalPool.priceUsd)
      : Math.round(ir.capital.amount || 2_000);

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
    if (req.needsJupiterQuote) {
      tasks.push(
        runner.checkJupiterExecution({
          outputMint: primaryPool.baseMint,
          amountUsd: Math.max(50, capitalUsd),
          poolReserveUsd: primaryPool.reserveUsd,
          feeBps: primaryPool.feeTierBps,
        }),
      );
    }
    if (req.needsOhlcv90d) {
      tasks.push(
        runner.analyzeOhlcvVolatility90d({
          poolAddress: primaryPool.address,
          spotPrice: primaryPool.priceUsd,
          capitalUsd: Math.max(100, capitalUsd),
        }),
      );
    }
    if (tasks.length > 0) {
      await Promise.all(tasks);
    }
  }

  return primaryPool;
}
