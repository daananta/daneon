import { describe, expect, it, vi, afterEach } from "vitest";
import {
  clearCoinGeckoCachesForTest,
  freshPoolSnapshot,
  fetchPoolOhlcv90d,
  fetchSolanaPools,
} from "@/lib/coingecko";
import {
  isPublicDryRunBalanceShortageError,
  isPublicDryRunQuoteVerified,
} from "@/lib/jupiter-simulate";
import { isExpectedPublicDryRunQuoteVerified } from "@/lib/protocol-simulate";
import {
  compileStrategyIR,
  translatePromptToStrategyIR,
  validateStrategyIR,
} from "@/lib/strategy-ir";
import { executionBinding, executionIssue } from "@/lib/strategy-ir/execution-availability";
import { verifyAndAttachMathAudit } from "@/lib/harness/math-verifier";
import { groundShockRowUpdateReply } from "@/lib/genui/element-patch";
import { evaluateHistoricalBacktest } from "@/lib/genui/historical-backtest";
import {
  evaluateGenUiApp,
  parseAndNormalizeGenUiAppSpec,
  resolveSpecCoupledPool,
  type GenUiAppSpec,
} from "@/lib/genui-engine";
import {
  AgentToolRunner,
  buildSafePriceMap,
  computeVolatilityFromCandles,
  isTrustedPoolForBaseSymbol,
  selectBestPoolForSymbol,
} from "@/lib/genui/tools";
import { runMonteCarloSimulation } from "@/lib/quant-pro";
import {
  buildExecutionFlowFromGenUi,
  buildExecutionScopeKey,
} from "@/lib/execution-flow";
import {
  buildInitialStrategyRun,
  findLatestStrategyRunForNode,
  type StrategyRunRecord,
} from "@/lib/strategy-runs";
import { buildSimulateAllToastDescription } from "@/panels/execution/step-presentation";
import {
  sanitizeDuplicateLpPairText,
} from "@/lib/execution-step-metrics";
import type { SolanaPool } from "@/lib/types";
import { DEFAULT_NODE_PARAMS } from "@/whiteboard/types";

const SOL_MINT = "So11111111111111111111111111111111111111112";
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const WIF_MINT = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";

const historyMeta = { base: { address: SOL_MINT }, quote: { address: USDC_MINT } };
const LIVE_SOL_POOL: SolanaPool = {
  observation: { source: "coingecko-pro", observedAt: Date.now() },
  clmmObservation: { source: "solana-rpc", venue: "orca", slot: 100, observedAt: Date.now(),
    address: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE", baseMint: SOL_MINT, quoteMint: USDC_MINT },
  address: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
  name: "SOL / USDC",
  baseSymbol: "SOL",
  quoteSymbol: "USDC",
  baseMint: SOL_MINT,
  quoteMint: USDC_MINT,
  dexId: "orca",
  dexName: "Orca",
  priceUsd: 138.4,
  priceChange24h: 2.1,
  volume24hUsd: 84_000_000,
  reserveUsd: 41_000_000,
  fdvUsd: 68_000_000_000,
  buys24h: 19_000,
  sells24h: 17_500,
  poolCreatedAt: "2023-03-10T00:00:00Z",
  feeTierBps: 4,
  estimatedBaseApr: 29.5,
  healthScore: 98,
  healthLabel: "Strong",
  isSolPaired: false,
  geckoTerminalUrl: "https://www.geckoterminal.com/solana/pools/Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
  jupiterSwapUrl: `https://jup.ag/swap/USDC-${SOL_MINT}`,
};

function makeSolLpSpec() {
  const ir = validateStrategyIR({
    mode: "strategy", locale: "en",
    capital: { amount: 2_000, denomination: "usd", symbol: "USDC" },
    horizonDays: 30, shockRange: { minPct: -30, maxPct: 40 },
    wantsBacktest90d: false, leverageAllowed: false,
    legs: [{ id: "orca_lp", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC",
      lowerPct: 15, upperPct: 15, funding: { source: "wallet", weightPct: 100 } }],
  }).ir!;
  return compileStrategyIR(ir, {
    pools: [LIVE_SOL_POOL], primaryPool: LIVE_SOL_POOL, risk: null, jupiter: null, volatility: null,
  }).spec;
}

const LIVE_WIF_POOL: SolanaPool = {
  ...LIVE_SOL_POOL,
  clmmObservation: undefined,
  address: "EP2ib6dYdEeqD8MfE2ezHCxX3kP3K2eLKkirfPm5eyMx",
  name: "WIF / SOL",
  baseSymbol: "WIF",
  quoteSymbol: "SOL",
  baseMint: WIF_MINT,
  quoteMint: SOL_MINT,
  priceUsd: 0.1172,
  isSolPaired: true,
};

afterEach(() => {
  vi.restoreAllMocks();
  clearCoinGeckoCachesForTest();
});

describe("Block 1 — Zero Mock / Synthetic CoinGecko Data", () => {
  it("returns empty pools with error (NEVER hardcoded $184.5 SOL fallback) when API fails on empty cache", async () => {
    clearCoinGeckoCachesForTest();
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("HTTP 429"));

    const res = await fetchSolanaPools("", "top-solana");
    expect(res.pools).toEqual([]);
    expect(res.source).toBe("fallback");
    expect(res.stale).toBe(false);
    expect(res.error).toContain("429");
  });

  it("returns stale-while-revalidate real cached snapshot on 429 after prior live fetch", async () => {
    clearCoinGeckoCachesForTest();
    let callNum = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      callNum += 1;
      if (callNum === 1) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "solana_Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
                type: "pool",
                attributes: {
                  address: LIVE_SOL_POOL.address,
                  name: "SOL / USDC 0.04%",
                  base_token_price_usd: "139.25",
                  price_change_percentage: { h24: "1.8" },
                  volume_usd: { h24: "80000000" },
                  reserve_in_usd: "40000000",
                  transactions: { h24: { buys: 12000, sells: 11000 } },
                },
                relationships: {
                  base_token: { data: { id: `solana_${SOL_MINT}` } },
                  quote_token: { data: { id: `solana_${USDC_MINT}` } },
                  dex: { data: { id: "orca" } },
                },
              },
            ],
            included: [
              { id: `solana_${SOL_MINT}`, type: "token", attributes: { address: SOL_MINT, symbol: "SOL", name: "Solana" } },
              { id: `solana_${USDC_MINT}`, type: "token", attributes: { address: USDC_MINT, symbol: "USDC", name: "USD Coin" } },
              { id: "orca", type: "dex", attributes: { name: "Orca" } },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Too Many Requests", { status: 429 });
    });

    const first = await fetchSolanaPools("SOL", "top-solana");
    expect(first.pools).toHaveLength(1);
    expect(first.pools[0].priceUsd).toBe(139.25);
    expect(first.stale).toBe(false);
    const snapshot = freshPoolSnapshot(LIVE_SOL_POOL.address);
    expect(snapshot?.json.data.attributes?.address).toBe(LIVE_SOL_POOL.address);
    expect(snapshot?.json.included).toHaveLength(3);
    expect(freshPoolSnapshot(LIVE_SOL_POOL.address.toLowerCase())).toBeNull();

    // Expire TTL using Date.now spy and trigger 429 upstream failure
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 120_000);
    try {
      expect(freshPoolSnapshot(LIVE_SOL_POOL.address)).toBeNull();
      const second = await fetchSolanaPools("SOL", "top-solana");
      expect(second.pools).toHaveLength(1);
      expect(second.pools[0].priceUsd).toBe(139.25); // real cached snapshot, NEVER $184.5
      expect(second.stale).toBe(true);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("coalesces candle reads, differentiates 429 from short history, then recovers", async () => {
    clearCoinGeckoCachesForTest();
    vi.stubEnv("COINGECKO_API_TIER", "public");
    vi.stubEnv("COINGECKO_API_KEY", "");
    const fetcher = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("Too many requests", { status: 429 }))
      .mockResolvedValueOnce(Response.json({ meta: historyMeta, data: { attributes: { ohlcv_list: [1, 2, 3].map(i =>
        [(Math.floor(Date.now() / 86_400_000) - i) * 86400, 99, 101, 98, 100, 12]) } } }));
    try {
      const read = () => fetchPoolOhlcv90d(LIVE_SOL_POOL.address, LIVE_SOL_POOL);
      const results = await Promise.all([read(), read(), read()]);
      for (const result of results) expect(result).toMatchObject({ candles: [], unavailableReason: "rate-limited" });
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect((await read()).candles).toHaveLength(3);
      expect(fetcher).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllEnvs();
      fetcher.mockRestore();
      clearCoinGeckoCachesForTest();
    }
  });

  it("falls back to real 4h OHLCV candles for new long-tail pools (<3 daily candles) and returns [] (ZERO sine wave) when unavailable", async () => {
    clearCoinGeckoCachesForTest();
    const nowSec = (Math.floor(Date.now() / 14_400_000) - 1) * 14400;
    const urlsCalled: string[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      urlsCalled.push(url);
      if (url.includes("/ohlcv/day")) {
        // Only 1 daily candle -> too new
        return new Response(
          JSON.stringify({ meta: historyMeta, data: { attributes: { ohlcv_list: [[(Math.floor(Date.now() / 86_400_000) - 1) * 86400, 1.0, 1.1, 0.9, 1.05, 50000]] } } }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/ohlcv/hour?aggregate=4&limit=91")) {
        return new Response(
          JSON.stringify({
            meta: historyMeta,
            data: {
              attributes: {
                ohlcv_list: [
                  [nowSec - 14400 * 0, 1.02, 1.06, 1.0, 1.05, 25000],
                  [nowSec - 14400 * 1, 0.99, 1.03, 0.98, 1.02, 22000],
                  [nowSec - 14400 * 2, 0.95, 1.01, 0.94, 0.99, 19000],
                  [nowSec - 14400 * 3, 0.92, 0.96, 0.91, 0.95, 18000],
                ],
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const hourlyRes = await fetchPoolOhlcv90d(LIVE_SOL_POOL.address, LIVE_SOL_POOL);
    expect(hourlyRes.candles).toHaveLength(4);
    expect(hourlyRes.timeframe).toBe("hour");
    expect(urlsCalled.some((u) => u.includes("/ohlcv/hour?aggregate=4&limit=91"))).toBe(true);

    // When both day & hour fail, NEVER fabricate synthetic sine-wave candles!
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("HTTP 503"));
    clearCoinGeckoCachesForTest();
    const emptyRes = await fetchPoolOhlcv90d(LIVE_SOL_POOL.address, LIVE_SOL_POOL);
    expect(emptyRes.candles).toEqual([]);
    expect(emptyRes.source).toBe("fallback");
  });
});

describe("Block 2.1 — SSOT Public Dry-Run Balance Shortage Detection", () => {
  it("recognizes Custom 6024/0x1788, 0x1, AccountNotInitialized (3012) while strictly rejecting slippage (6001)", () => {
    expect(
      isPublicDryRunBalanceShortageError({
        rpcErr: { InstructionError: [3, { Custom: 6024 }] },
        logs: ["Program JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 failed: custom program error: 0x1788"],
        errSummary: "Instruction #3 failed with Custom error 6024 (0x1788)",
      }),
    ).toBe(true);

    expect(
      isPublicDryRunBalanceShortageError({
        rpcErr: { InstructionError: [2, { Custom: 3012 }] },
        logs: ["AnchorError: AccountNotInitialized"],
        errSummary: "AccountNotInitialized (3012)",
      }),
    ).toBe(true);

    // Genuine slippage failure MUST NEVER be treated as signer balance shortage
    expect(
      isPublicDryRunBalanceShortageError({
        rpcErr: { InstructionError: [3, { Custom: 6001 }] },
        logs: ["Program JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 failed: custom program error: 0x1771"],
        errSummary: "SlippageToleranceExceeded (6001 / 0x1771)",
      }),
    ).toBe(false);
  });

  it("allows Demo Buy ($2,500) on verified public-dry-run quote with 6024/0x1788 while blocking connected-wallet mode", () => {
    const demoBuyAccepted = isPublicDryRunQuoteVerified({
      simulationMode: "public-dry-run",
      ok: false,
      hasValidQuote: true,
      targetProgramInvoked: true,
      signerBalanceLimited: true,
      rpcErr: { InstructionError: [3, { Custom: 6024 }] },
      logs: [
        "Program JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 invoke [1]",
        "Program JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 failed: custom program error: 0x1788",
      ],
      errSummary: "InsufficientFunds (6024 / 0x1788)",
    });
    expect(demoBuyAccepted).toBe(true);

    // Real connected wallet MUST stay strictly blocked
    const realWalletAccepted = isPublicDryRunQuoteVerified({
      simulationMode: "connected-wallet",
      ok: false,
      hasValidQuote: true,
      targetProgramInvoked: true,
      signerBalanceLimited: true,
      rpcErr: { InstructionError: [3, { Custom: 6024 }] },
      errSummary: "InsufficientFunds (6024 / 0x1788)",
    });
    expect(realWalletAccepted).toBe(false);

    // protocol-simulate delegates to the exact same SSOT logic
    expect(
      isExpectedPublicDryRunQuoteVerified({
        simulationMode: "public-dry-run",
        ok: false,
        outAmountUi: 18.2,
        errSummary: "Instruction #3 failed with Custom error 6024 (0x1788)",
        targetProgramInvoked: true,
      }),
    ).toBe(true);
    expect(
      isExpectedPublicDryRunQuoteVerified({
        simulationMode: "public-dry-run",
        ok: false,
        outAmountUi: 18.2,
        errSummary: "SlippageToleranceExceeded (6001 / 0x1771)",
        targetProgramInvoked: true,
      }),
    ).toBe(false);
  });
});

describe("Block 2.2 — Negated Leverage Override & groundShockRowUpdateReply Guard", () => {
  it("forbids borrow legs when leverageAllowed=false and compiles 0x Kamino USDC supply (never 2x borrow)", () => {
    const rejected = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 5_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -40, maxPct: 40 },
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [
        { id: "col_usdc", kind: "spot", asset: "USDC", funding: { source: "wallet", weightPct: 100 } },
        { id: "bad_borrow", kind: "borrow", protocol: "kamino", collateralLegId: "col_usdc", borrowAsset: "USDC", ltvPct: 50 },
      ],
    });
    expect(rejected.ok).toBe(false);

    const supplyIr = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 5_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -40, maxPct: 40 },
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [{ id: "supply_kamino", kind: "supply", protocol: "kamino", asset: "USDC", aprPct: 6.5, funding: { source: "wallet", weightPct: 100 } }],
    }).ir!;
    const compiled = compileStrategyIR(supplyIr, { pools: [LIVE_SOL_POOL], primaryPool: LIVE_SOL_POOL, risk: null, jupiter: null, volatility: null });
    const keys = compiled.spec.inputs.map((i) => i.key).join(",");
    expect(keys).not.toMatch(/leverage|ltv|borrow/i);
  });

  it("forbids groundShockRowUpdateReply from hijacking newly created strategy replies when prevSpec is absent", () => {
    const supplyIr = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 5_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -40, maxPct: 40 },
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [{ id: "supply_kamino", kind: "supply", protocol: "kamino", asset: "USDC", aprPct: 6.5, funding: { source: "wallet", weightPct: 100 } }],
    }).ir!;
    const newStrategySpec = compileStrategyIR(supplyIr, { pools: [LIVE_SOL_POOL], primaryPool: LIVE_SOL_POOL, risk: null, jupiter: null, volatility: null }).spec;
    const originalReply = "Đã tạo mô hình gửi 100% USDC trên Kamino không đòn bẩy.";

    const res = groundShockRowUpdateReply({
      prevSpec: undefined,
      nextSpec: newStrategySpec,
      prompt: "gửi USDC trên Kamino, không đòn bẩy",
      reply: originalReply,
      pool: LIVE_SOL_POOL,
      isVi: true,
    });

    expect(res.reply).toBe(originalReply);
    expect(res.groundedShockRows).toEqual([]);
  });
});

describe("Block 2.3 & 2.4 — SSOT Price Pill, Clean Labels, Tab State Isolation & Risk Toast", () => {
  it("couples WIF symbol + WIF $0.1172 price even when fallback activePool is SOL ($138.4)", () => {
    const wifSpec: GenUiAppSpec = {
      version: "1.0",
      badge: "WIF Entry Check",
      subtitle: "WIF safety check",
      inputs: [{ key: "entryUsd", label: "Entry", kind: "slider", min: 100, max: 10000, step: 100, defaultValue: 1000, unit: "$" }],
      widgets: [{ type: "kpi-grid", items: [{ label: "Spot", formula: "spotPrice", format: "price" }] }],
      swapTargetSymbol: "WIF",
      evaluatedSpotSymbol: "WIF",
      evaluatedSpotMint: WIF_MINT,
      evaluatedSpotPriceUsd: 0.1172,
    };

    // Case A: WIF pool not yet in store -> must NEVER output SOL $0.1172
    const unhydrated = resolveSpecCoupledPool(wifSpec, LIVE_SOL_POOL, [LIVE_SOL_POOL]);
    expect(unhydrated.symbol).toBe("WIF");
    expect(unhydrated.priceUsd).toBe(0.1172);
    expect(unhydrated.mint).toBe(WIF_MINT);
    expect(unhydrated.pool).toBeNull();
    expect(unhydrated.poolMatchedTarget).toBe(false);
    const impostor = { ...LIVE_WIF_POOL, baseMint: SOL_MINT, priceUsd: 138.4 };
    const differentVenue = { ...LIVE_WIF_POOL, address: LIVE_SOL_POOL.address };
    const pinned = { ...wifSpec, swapTargetPoolAddress: LIVE_WIF_POOL.address };
    expect(resolveSpecCoupledPool(pinned, impostor, [differentVenue]).pool).toBeNull();
    expect(resolveSpecCoupledPool(pinned, differentVenue, [impostor, LIVE_WIF_POOL]).pool).toEqual(LIVE_WIF_POOL);
    expect(resolveSpecCoupledPool({ ...wifSpec, evaluatedSpotMint: undefined }, impostor, [LIVE_WIF_POOL]).pool).toBeNull();

    // Case B: WIF pool present in store -> resolves to exact WIF pool
    const hydrated = resolveSpecCoupledPool(wifSpec, LIVE_SOL_POOL, [LIVE_SOL_POOL, LIVE_WIF_POOL]);
    expect(hydrated.symbol).toBe("WIF");
    expect(hydrated.pool?.address).toBe(LIVE_WIF_POOL.address);
    expect(hydrated.priceUsd).toBe(0.1172);

    // Case C: CoinGecko returns leading-cashtag `$WIF` symbol -> MUST still match `WIF` cleanly!
    const dollarWifPool: SolanaPool = { ...LIVE_WIF_POOL, baseSymbol: "$WIF", name: "$WIF / SOL" };
    expect(isTrustedPoolForBaseSymbol(dollarWifPool, "WIF")).toBe(true);
    expect(selectBestPoolForSymbol([LIVE_SOL_POOL, dollarWifPool], "WIF")?.address).toBe(
      LIVE_WIF_POOL.address,
    );
    expect(buildSafePriceMap([dollarWifPool]).WIF).toBe(0.1172);
  });

  it("sanitizes both USDC/USDC and USDC + USDC LP labels cleanly", () => {
    expect(sanitizeDuplicateLpPairText("Nạp LP USDC + USDC", "SOL", "USDC")).toBe(
      "Nạp LP SOL + USDC",
    );
    expect(sanitizeDuplicateLpPairText("Add USDC/USDC LP", "SOL", "USDC")).toBe(
      "Add SOL/USDC LP",
    );
  });

  it("keeps a bound spec without steps analysis only even with LP sliders, a title and a prompt", () => {
    for (const executionSteps of [undefined, []]) {
      const spec = { ...makeSolLpSpec(), specId: "analysis", executionSteps, executionEdges: [] };
      spec.strategySource!.executionBinding = executionBinding(spec);
      expect(executionIssue(spec, LIVE_SOL_POOL)).toBeUndefined();
      const flow = buildExecutionFlowFromGenUi({
        genUiNode: { id: "lp", kind: "genui-app", title: "Orca LP ±15%", params: DEFAULT_NODE_PARAMS,
          poolAddress: LIVE_SOL_POOL.address, genUiApp: spec, genUiValues: { capitalUsd: 2_000 } },
        pool: LIVE_SOL_POOL, prompt: "Deposit $2,000 on Orca",
      });
      expect(flow).toMatchObject({
        titleEn: "Analysis only", sourceGenUiNodeId: "lp", specId: "analysis", steps: [], edges: [],
      });
    }
  });

  it("isolates StrategyRunRecord & ExecutionScopeKey strictly by (nodeId + specId) so new tabs never inherit ✓ Executed", () => {
    const specA = { ...makeSolLpSpec(), specId: "spec_tab_a" };
    const specB = { ...specA, specId: "spec_tab_b" };

    const flowA = buildExecutionFlowFromGenUi({
      genUiNode: { id: "node_genui_1", kind: "genui-app", title: "A", poolAddress: LIVE_SOL_POOL.address, collapsed: false, params: { ...DEFAULT_NODE_PARAMS, capitalUsd: 2000 }, genUiApp: specA },
      pool: LIVE_SOL_POOL,
      allPools: [LIVE_SOL_POOL],
      isVi: false,
    });
    const flowB = buildExecutionFlowFromGenUi({
      genUiNode: { id: "node_genui_1", kind: "genui-app", title: "B", poolAddress: LIVE_SOL_POOL.address, collapsed: false, params: { ...DEFAULT_NODE_PARAMS, capitalUsd: 2000 }, genUiApp: specB },
      pool: LIVE_SOL_POOL,
      allPools: [LIVE_SOL_POOL],
      isVi: false,
    });

    expect(flowA.steps.map(s => s.protocol)).toEqual(["solana-audit", "jupiter", "orca"]);
    expect(flowB.steps).toEqual(flowA.steps);
    expect(buildExecutionScopeKey(flowA)).not.toBe(buildExecutionScopeKey(flowB));

    const executedRunA: StrategyRunRecord = {
      ...buildInitialStrategyRun({
        config: flowA,
        resolvedAmounts: {},
        executionMode: "step-by-step",
        tradingMode: "demo",
        entryPriceUsd: 138.4,
      }),
      status: "completed",
    };
    executedRunA.steps = executedRunA.steps.map((s) => ({ ...s, state: "executed" }));

    // Tab A finds its executed run; Tab B (same reused node_genui_1, new specId) MUST start cleanly idle!
    expect(
      findLatestStrategyRunForNode([executedRunA], {
        nodeId: "node_genui_1",
        specId: "spec_tab_a",
      }),
    ).not.toBeNull();
    expect(
      findLatestStrategyRunForNode([executedRunA], {
        nodeId: "node_genui_1",
        specId: "spec_tab_b",
      }),
    ).toBeNull();
  });

  it("surfaces exact step name + brief reason in Simulate All toast when warnCount or errCount > 0", () => {
    const desc = buildSimulateAllToastDescription({
      totalSteps: 5,
      okCount: 4,
      warnCount: 1,
      errCount: 0,
      warnedDetails: ["Step 3 (Orca LP): dry-run signer balance limited"],
      errorDetails: [],
      latestSlot: 312_000_000,
      totalCu: 245_000,
      isVi: false,
    });
    expect(desc).toContain("Step 3 (Orca LP): dry-run signer balance limited");
    expect(desc).toContain("4/5 PASS");
  });
});

describe("Review Hardening — End-to-End Edge Cases (Empty History, 4h Scaling, Frozen Token, SSOT LP & Coupled Pool)", () => {
  it("preserves empty-candle historical-backtest widget through Zod & normalizer so honest insufficient-history UI is reachable", () => {
    const ir = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 5_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 90,
      shockRange: { minPct: -40, maxPct: 50 },
      wantsBacktest90d: true,
      leverageAllowed: false,
      legs: [{ id: "lp_sol", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, funding: { source: "wallet", weightPct: 100 } }],
    }).ir!;
    const spec = compileStrategyIR(ir, {
      pools: [LIVE_SOL_POOL],
      primaryPool: LIVE_SOL_POOL,
      risk: null,
      jupiter: null,
      volatility: null,
      ohlcvCandles: [],
      ohlcvSource: "fallback",
    }).spec;

    const normalized = parseAndNormalizeGenUiAppSpec(spec);
    expect(normalized).not.toBeNull();
    const btRaw = normalized!.widgets.find((w) => w.type === "historical-backtest");
    expect(btRaw?.type).toBe("historical-backtest");
    if (btRaw?.type === "historical-backtest") {
      expect(btRaw.candles).toEqual([]);
    }

    const evaluated = evaluateGenUiApp(normalized!, undefined, { spotPrice: 138.4 });
    const btEval = evaluated.widgets.find((w) => w.type === "historical-backtest");
    expect(btEval?.type).toBe("historical-backtest");
    if (btEval?.type === "historical-backtest") {
      expect(btEval.points).toEqual([]);
      expect(btEval.daysCount).toBe(0);
    }
  });

  it("handles empty CoinGecko pools gracefully in scanMultiPoolStrategies without throwing TypeError", async () => {
    clearCoinGeckoCachesForTest();
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("HTTP 429"));

    const runner = new AgentToolRunner(undefined, undefined, "en");
    const scan = await runner.scanMultiPoolStrategies({ capitalUsd: 3_000 });
    expect(scan).toBeNull();
  });

  it("scales 4-hour long-tail OHLCV candles accurately in cache, backtest fees, volatility, and Monte Carlo (no 6x fee inflation)", async () => {
    clearCoinGeckoCachesForTest();
    const startSec = (Math.floor(Date.now() / 14_400_000) - 90) * 14400;
    // 90 bars at 4h cadence = 15 days total (NOT 90 days!)
    const fourHourList: number[][] = [];
    for (let i = 0; i < 90; i += 1) {
      const ts = startSec + (89 - i) * 14_400; // newest-first like CoinGecko API
      const c = 100 * (1 + (i % 2 === 0 ? 0.01 : -0.01));
      fourHourList.push([ts, c, c * 1.005, c * 0.995, c, 50_000]);
    }
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/ohlcv/day")) {
        return new Response(JSON.stringify({ meta: historyMeta, data: { attributes: { ohlcv_list: [] } } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/ohlcv/hour?aggregate=4&limit=91")) {
        return new Response(
          JSON.stringify({ meta: historyMeta, data: { attributes: { ohlcv_list: fourHourList } } }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const poolAddr = LIVE_SOL_POOL.address;
    const first = await fetchPoolOhlcv90d(poolAddr, LIVE_SOL_POOL);
    expect(first.timeframe).toBe("hour");
    // Second call (cache hit) MUST preserve timeframe="hour"
    const second = await fetchPoolOhlcv90d(poolAddr, LIVE_SOL_POOL);
    expect(second.timeframe).toBe("hour");

    // Evaluate backtest on flat-ish 90 x 4h candles (15 days): fees MUST be ~15 days, NOT 90 days!
    const btCandles = first.candles.map((c) => ({ t: c.timestamp, d: c.dateLabel, c: c.close, h: c.high, l: c.low }));
    const bt4h = evaluateHistoricalBacktest(
      {
        type: "historical-backtest",
        title: "Backtest",
        strategy: "clmm-lp",
        symbol: "NEW",
        candles: btCandles,
      },
      { capitalUsd: 10_000, rangePct: 15, baseAprPct: 100 },
    );
    expect(bt4h.daysCount).toBe(15);

    // Compare against 90 daily candles with identical prices: 4h fees must be ~1/6 of 90-day fees
    const dailyCandles = btCandles.map((c, idx) => ({ ...c, t: startSec + idx * 86_400 }));
    const bt90d = evaluateHistoricalBacktest(
      {
        type: "historical-backtest",
        title: "Backtest",
        strategy: "clmm-lp",
        symbol: "NEW",
        candles: dailyCandles,
      },
      { capitalUsd: 10_000, rangePct: 15, baseAprPct: 100 },
    );
    expect(bt90d.daysCount).toBe(90);
    expect(bt4h.totalFeesUsd).toBeGreaterThan(0);
    expect(bt4h.totalFeesUsd).toBeLessThan(bt90d.totalFeesUsd / 5);

    // Volatility from 4h candles MUST be ~sqrt(6) times higher than treating same returns as daily
    const vol4h = computeVolatilityFromCandles(poolAddr, 100, first.candles, "coingecko-pro");
    const volAsDaily = computeVolatilityFromCandles(
      poolAddr,
      100,
      first.candles.map((c, idx) => ({ ...c, timestamp: startSec + idx * 86_400 })),
      "coingecko-pro",
    );
    expect(vol4h.sigmaDailyPct).toBeGreaterThan(volAsDaily.sigmaDailyPct * 2.2);

    // Monte Carlo collapses 4h series into daily closes (no 2.45x vol understatement)
    const mc = runMonteCarloSimulation({
      candles: first.candles,
      spotPrice: 100,
      capitalUsd: 5_000,
      rangeMinPct: -15,
      rangeMaxPct: 15,
      feeAprPct: 50,
      horizonDays: 30,
      paths: 200,
      seed: 42,
    });
    expect(mc.method).toBe("block-bootstrap");
    expect(Number.isFinite(mc.expectedLpNetUsd)).toBe(true);
  });

  it("strictly rejects frozen/honeypot token errors in isPublicDryRunBalanceShortageError (never falsely softens)", () => {
    expect(
      isPublicDryRunBalanceShortageError({
        rpcErr: { InstructionError: [2, { Custom: 17 }] },
        logs: ["Program log: Error: token account is frozen"],
        errSummary: "Instruction #2 failed: token account is frozen (0x11)",
      }),
    ).toBe(false);

    expect(
      isPublicDryRunBalanceShortageError({
        rpcErr: { InstructionError: [1, { Custom: 17 }] },
        logs: ["Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb failed: AccountFrozen"],
        errSummary: "AccountFrozen (Custom 17)",
      }),
    ).toBe(false);
  });

  it("rejects LLM borrow hallucination when leverageAllowed=false in translatePromptToStrategyIR and retries cleanly to kind='supply'", async () => {
    let llmCall = 0;
    const seenFeedback: string[] = [];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      llmCall += 1;
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        messages?: Array<{ role: string; content: string }>;
      };
      const lastUser = [...(body.messages ?? [])].reverse().find((m) => m.role === "user");
      if (lastUser?.content) seenFeedback.push(lastUser.content);

      const irPayload =
        llmCall === 1
          ? {
              mode: "strategy",
              locale: "vi",
              capital: { amount: 5000, denomination: "usd", symbol: "USDC" },
              horizonDays: 30,
              shockRange: { minPct: -40, maxPct: 40 },
              wantsBacktest90d: false,
              leverageAllowed: false,
              legs: [
                { id: "col", kind: "spot", asset: "USDC", funding: { source: "wallet", weightPct: 100 } },
                { id: "bad_b", kind: "borrow", protocol: "kamino", collateralLegId: "col", borrowAsset: "USDC", ltvPct: 50 },
              ],
            }
          : {
              mode: "strategy",
              locale: "vi",
              capital: { amount: 5000, denomination: "usd", symbol: "USDC" },
              horizonDays: 30,
              shockRange: { minPct: -40, maxPct: 40 },
              wantsBacktest90d: false,
              leverageAllowed: false,
              legs: [
                { id: "supply_kamino", kind: "supply", protocol: "kamino", asset: "USDC", aprPct: 6.5, funding: { source: "wallet", weightPct: 100 } },
              ],
            };

      return new Response(
        JSON.stringify({
          choices: [{ finish_reason: "stop", message: { content: JSON.stringify(irPayload) } }],
          usage: { prompt_tokens: 500, completion_tokens: 120, total_tokens: 620 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    try {
      const res = await translatePromptToStrategyIR({
        prompt: "gửi USDC trên Kamino, không đòn bẩy",
        uiLocale: "vi",
        config: { apiKey: "test-key", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", isThinkingDisabled: true },
      });
      expect(llmCall).toBe(2);
      expect(seenFeedback[1]).toContain("leverageAllowed is false");
      expect(res.ir?.legs[0].kind).toBe("supply");
      const compiled = compileStrategyIR(res.ir!, { pools: [LIVE_SOL_POOL], primaryPool: LIVE_SOL_POOL, risk: null, jupiter: null, volatility: null });
      expect(compiled.spec.inputs.map((i) => i.key).join(",")).not.toMatch(/leverage|ltv|borrow/i);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("sanitizes degenerate USDC/USDC & USDC + USDC LP steps at SSOT, prevents SOL mint leak, and cleans LLM toggle labels", () => {
    // 1. Degenerate LP step sanitized inside buildExecutionFlowFromGenUi
    const compiled = makeSolLpSpec();
    const badLpSpec: GenUiAppSpec = {
      version: "1.0",
      evaluatedSpotSymbol: compiled.evaluatedSpotSymbol,
      evaluatedSpotMint: compiled.evaluatedSpotMint,
      evaluatedSpotPriceUsd: compiled.evaluatedSpotPriceUsd,
      swapTargetPoolAddress: compiled.swapTargetPoolAddress,
      strategySource: compiled.strategySource,
      specId: "spec_bad_lp",
      badge: "LP Test",
      subtitle: "SOL LP",
      inputs: [
        { key: "capitalUsd", label: "Capital", kind: "slider", min: 500, max: 10000, step: 100, defaultValue: 2000, unit: "$" },
        { key: "modeToggle", label: "Mode (0=Spot WIF, 1=LP SOL)", kind: "toggle", min: 0, max: 1, step: 1, defaultValue: 1 },
      ],
      widgets: [{ type: "kpi-grid", items: [{ label: "Cap", formula: "capitalUsd", format: "usd" }] }],
      executionSteps: [
        {
          id: "step_orca_lp",
          inputMint: SOL_MINT,
          secondaryInputMint: USDC_MINT,
          poolAddress: LIVE_SOL_POOL.address,
          protocol: "orca",
          action: "lp",
          title: "Deposit USDC + USDC LP on Orca",
          subtitle: "Pair USDC/USDC liquidity",
          inputSymbol: "USDC",
          outputSymbol: "USDC/USDC",
          amountFormula: "capitalUsd",
        },
      ],
    };

    const normalized = verifyAndAttachMathAudit(parseAndNormalizeGenUiAppSpec(badLpSpec)!, LIVE_SOL_POOL);
    normalized.strategySource!.executionBinding = executionBinding(normalized);
    expect(executionIssue(normalized, LIVE_SOL_POOL)).toBeUndefined();
    const toggle = normalized.inputs.find((i) => i.key === "modeToggle");
    expect(toggle?.label).not.toMatch(/0\s*=|1\s*=/);
    expect(toggle?.label).toBe("Execute LP SOL (Off = Spot WIF)");

    const flow = buildExecutionFlowFromGenUi({
      genUiNode: {
        id: "node_lp_ssot",
        kind: "genui-app",
        title: "LP Test",
        poolAddress: LIVE_SOL_POOL.address,
        collapsed: false,
        params: { ...DEFAULT_NODE_PARAMS, capitalUsd: 2000 },
        genUiApp: normalized,
      },
      pool: LIVE_SOL_POOL,
      allPools: [LIVE_SOL_POOL],
      isVi: false,
    });
    const lpStep = flow.steps.find((s) => s.protocol === "orca");
    expect(lpStep).toBeDefined();
    expect(lpStep!.outputSymbol).toBe("SOL/USDC");
    expect(lpStep!.inputSymbol).toBe("SOL");
    expect(lpStep!.secondaryInputSymbol).toBe("USDC");
    expect(lpStep!.titleEn).toBe("Deposit SOL + USDC LP on Orca");
    expect(lpStep!.subtitleEn).toBe("Pair SOL/USDC liquidity");

    // 2. resolveSpecCoupledPool without evalMint NEVER leaks SOL_MINT into a WIF spec
    const wifNoMintSpec: GenUiAppSpec = {
      ...normalized,
      strategySource: undefined,
      evaluatedSpotMint: undefined,
      swapTargetPoolAddress: undefined,
      swapTargetSymbol: "WIF",
      evaluatedSpotSymbol: "WIF",
      evaluatedSpotPriceUsd: 0.1172,
    };
    const coupled = resolveSpecCoupledPool(wifNoMintSpec, LIVE_SOL_POOL, [LIVE_SOL_POOL]);
    expect(coupled.symbol).toBe("WIF");
    expect(coupled.priceUsd).toBe(0.1172);
    expect(coupled.mint).toBeNull();
    expect(coupled.pool?.baseMint).not.toBe(SOL_MINT);
    expect(coupled.pool?.address).not.toBe(LIVE_SOL_POOL.address);
  });
});
