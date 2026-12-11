import { describe, expect, it, vi, afterEach } from "vitest";
import {
  clearCoinGeckoCachesForTest,
  fetchPoolOhlcv90d,
  fetchSolanaPools,
} from "@/lib/coingecko";
import {
  isPublicDryRunBalanceShortageError,
  isPublicDryRunQuoteVerified,
} from "@/lib/jupiter-simulate";
import { isExpectedPublicDryRunQuoteVerified } from "@/lib/protocol-simulate";
import { classifyPromptIntent } from "@/lib/genui/intent";
import {
  buildClmmLpVsHodlSpec,
  buildCrossAssetSpotVsLpSpec,
  detectBespokeGenUiFallback,
} from "@/lib/genui/presets";
import { runLlmReActPlanner } from "@/lib/genui/llm-planner";
import { groundShockRowUpdateReply } from "@/lib/genui/element-patch";
import { evaluateHistoricalBacktest } from "@/lib/genui/historical-backtest";
import {
  buildLeverageLpCashflowFallbackSpec,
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
import {
  buildSimulateAllToastDescription,
  sanitizeDuplicateLpPairText,
} from "@/panels/execution/ExecutionFlowPanel";
import type { SolanaPool } from "@/lib/types";
import { DEFAULT_NODE_PARAMS } from "@/whiteboard/types";

const SOL_MINT = "So11111111111111111111111111111111111111112";
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const WIF_MINT = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";

const LIVE_SOL_POOL: SolanaPool = {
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

const LIVE_WIF_POOL: SolanaPool = {
  ...LIVE_SOL_POOL,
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

    // Expire TTL using Date.now spy and trigger 429 upstream failure
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 120_000);
    try {
      const second = await fetchSolanaPools("SOL", "top-solana");
      expect(second.pools).toHaveLength(1);
      expect(second.pools[0].priceUsd).toBe(139.25); // real cached snapshot, NEVER $184.5
      expect(second.stale).toBe(true);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("falls back to real 4h OHLCV candles for new long-tail pools (<3 daily candles) and returns [] (ZERO sine wave) when unavailable", async () => {
    clearCoinGeckoCachesForTest();
    const nowSec = Math.floor(Date.now() / 1000);
    const urlsCalled: string[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      urlsCalled.push(url);
      if (url.includes("/ohlcv/day")) {
        // Only 1 daily candle -> too new
        return new Response(
          JSON.stringify({ data: { attributes: { ohlcv_list: [[nowSec, 1.0, 1.1, 0.9, 1.05, 50000]] } } }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/ohlcv/hour?aggregate=4&limit=90")) {
        return new Response(
          JSON.stringify({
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

    const hourlyRes = await fetchPoolOhlcv90d("NewLongTailPool111111111111111111111111111");
    expect(hourlyRes.candles).toHaveLength(4);
    expect(hourlyRes.timeframe).toBe("hour");
    expect(urlsCalled.some((u) => u.includes("/ohlcv/hour?aggregate=4&limit=90"))).toBe(true);

    // When both day & hour fail, NEVER fabricate synthetic sine-wave candles!
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("HTTP 503"));
    const emptyRes = await fetchPoolOhlcv90d("DeadOrEmptyPool111111111111111111111111111");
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
  it("locks hasLeverageOrBorrow=false for 'gửi USDC trên Kamino, không đòn bẩy' and builds 0x Kamino supply (never 2x borrow)", () => {
    const prompts = [
      "gửi USDC trên Kamino, không đòn bẩy",
      "supply $5,000 USDC on Kamino with no leverage",
      "unleveraged Kamino USDC earn vault",
      "gửi $3,000 USDC trên Kamino kiếm lãi",
      "gửi USDC trên Kamino không vay",
    ];
    for (const p of prompts) {
      const ctx = classifyPromptIntent(p);
      expect(ctx.flags.hasLeverageOrBorrow, `Prompt failed: ${p}`).toBe(false);
      expect(ctx.params.lending, `Prompt leaked lending: ${p}`).toBeNull();
      expect(ctx.primaryIntent, `Prompt hijacked to leveraged-borrow: ${p}`).not.toBe("leveraged-borrow");
    }

    const fallback = detectBespokeGenUiFallback(
      "gửi USDC trên Kamino, không đòn bẩy",
      LIVE_SOL_POOL,
    );
    expect(fallback).not.toBeNull();
    expect(fallback!.spec.badge).toContain("100% Kamino USDC");
    const keys = fallback!.spec.inputs.map((i) => i.key).join(",");
    expect(keys).not.toMatch(/leverage|ltv|borrow/i);

    // Positive borrow prompt MUST still keep hasLeverageOrBorrow = true
    const borrowCtx = classifyPromptIntent(
      "100 SOL: stake Jito -> Kamino 40% LTV borrow USDC -> Orca ±15% LP",
    );
    expect(borrowCtx.flags.hasLeverageOrBorrow).toBe(true);
  });

  it("forbids groundShockRowUpdateReply from hijacking newly created strategy replies when prevSpec is absent", () => {
    const newStrategySpec = detectBespokeGenUiFallback(
      "gửi USDC trên Kamino, không đòn bẩy",
      LIVE_SOL_POOL,
    )!.spec;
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
    expect(unhydrated.pool?.baseSymbol).toBe("WIF");
    expect(unhydrated.pool?.priceUsd).toBe(0.1172);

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

  it("sanitizes both USDC/USDC and USDC + USDC LP labels and removes raw (0=Spot, 1=LP) toggle label", () => {
    expect(sanitizeDuplicateLpPairText("Nạp LP USDC + USDC", "SOL", "USDC")).toBe(
      "Nạp LP SOL + USDC",
    );
    expect(sanitizeDuplicateLpPairText("Add USDC/USDC LP", "SOL", "USDC")).toBe(
      "Add SOL/USDC LP",
    );

    const crossAsset = buildCrossAssetSpotVsLpSpec({
      prompt: "So sánh $2,500 vào Spot WIF hay LP SOL/USDC ±8% trong 14 ngày",
      pool: LIVE_SOL_POOL,
      intentCtx: classifyPromptIntent("So sánh $2,500 vào Spot WIF hay LP SOL/USDC ±8% trong 14 ngày"),
      isVi: false,
    });
    const toggle = crossAsset.spec.inputs.find((i) => i.key === "chooseOptionLp");
    expect(toggle?.label).not.toMatch(/0\s*=|1\s*=/);
    expect(toggle?.label).toBe("Execute SOL LP (Off = Spot WIF)");
  });

  it("isolates StrategyRunRecord & ExecutionScopeKey strictly by (nodeId + specId) so new tabs never inherit ✓ Executed", () => {
    const specA: GenUiAppSpec = {
      version: "1.0",
      specId: "spec_tab_a",
      badge: "Strategy A",
      subtitle: "SOL LP",
      inputs: [{ key: "capitalUsd", label: "Capital", kind: "slider", min: 500, max: 10000, step: 100, defaultValue: 2000, unit: "$" }],
      widgets: [{ type: "kpi-grid", items: [{ label: "Cap", formula: "capitalUsd", format: "usd" }] }],
    };
    const specB: GenUiAppSpec = { ...specA, specId: "spec_tab_b", badge: "Strategy B" };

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
    const spec = buildClmmLpVsHodlSpec({
      pool: LIVE_SOL_POOL,
      capitalUsd: 5_000,
      rangePct: 15,
      horizonDays: 90,
      isVi: false,
      candles90d: [],
      ohlcvSource: "fallback",
      explicitBacktestRequested: true,
    });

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
    const startSec = 1_760_000_000;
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
        return new Response(JSON.stringify({ data: { attributes: { ohlcv_list: [] } } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/ohlcv/hour?aggregate=4&limit=90")) {
        return new Response(
          JSON.stringify({ data: { attributes: { ohlcv_list: fourHourList } } }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const poolAddr = "FourHourPool1111111111111111111111111111111";
    const first = await fetchPoolOhlcv90d(poolAddr);
    expect(first.timeframe).toBe("hour");
    // Second call (cache hit) MUST preserve timeframe="hour"
    const second = await fetchPoolOhlcv90d(poolAddr);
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

  it("keeps '2x multiply' on Kamino leveraged while keeping unleveraged Kamino supply at 0x", () => {
    const multCtx = classifyPromptIntent("gửi 5000 USDC trên Kamino 2x multiply");
    expect(multCtx.flags.hasLeverageOrBorrow).toBe(true);

    const safeCtx = classifyPromptIntent("gửi USDC trên Kamino, không đòn bẩy");
    expect(safeCtx.flags.hasLeverageOrBorrow).toBe(false);
    expect(safeCtx.params.explicitNoLeverage).toBe(true);
  });

  it("rejects LLM 2x Kamino borrow hallucination on 'gửi USDC trên Kamino, không đòn bẩy' even when primaryIntent is general-analysis", async () => {
    const prompt = "gửi USDC trên Kamino, không đòn bẩy";
    const ctx = classifyPromptIntent(prompt);
    expect(ctx.primaryIntent).toBe("general-analysis");

    const kaminoBorrowHallucination = buildLeverageLpCashflowFallbackSpec(LIVE_SOL_POOL, true);
    const cleanSupplySpec = detectBespokeGenUiFallback(prompt, LIVE_SOL_POOL)!.spec;

    let llmCall = 0;
    const seenCorrections: string[] = [];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      llmCall += 1;
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        messages?: Array<{ role: string; content: string }>;
      };
      const lastUser = [...(body.messages ?? [])].reverse().find((m) => m.role === "user");
      if (lastUser?.content) seenCorrections.push(lastUser.content);

      const plan =
        llmCall === 1
          ? {
              action: "replace",
              reply: "Kamino 2x borrow strategy.",
              newNodes: [
                {
                  kind: "genui-app",
                  title: "Kamino 2x Borrow",
                  poolAddress: LIVE_SOL_POOL.address,
                  genUiApp: kaminoBorrowHallucination,
                },
              ],
            }
          : {
              action: "replace",
              reply: "Gửi 100% USDC trên Kamino không đòn bẩy.",
              newNodes: [
                {
                  kind: "genui-app",
                  title: "Kamino Supply USDC (0x)",
                  poolAddress: LIVE_SOL_POOL.address,
                  genUiApp: cleanSupplySpec,
                },
              ],
            };

      return new Response(
        JSON.stringify({
          choices: [{ finish_reason: "stop", message: { content: JSON.stringify(plan) } }],
          usage: { prompt_tokens: 900, completion_tokens: 250, total_tokens: 1150 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    try {
      const runner = new AgentToolRunner(undefined, "test-kamino-unleveraged-llm", "vi");
      runner.evidence.primaryPool = LIVE_SOL_POOL;
      runner.evidence.pools = [LIVE_SOL_POOL];

      const res = await runLlmReActPlanner({
        prompt,
        currentGraph: { nodes: [], edges: [] },
        effectivePoolAddr: LIVE_SOL_POOL.address,
        activePoolMeta: LIVE_SOL_POOL,
        resolvedBoardPools: [LIVE_SOL_POOL],
        conversationHistory: [],
        runner,
        overrides: {},
        baseUrl: "https://api.deepseek.com/v1",
        apiKey: "test-key",
        model: "deepseek-chat",
        isThinkingDisabled: true,
      });

      expect(llmCall).toBe(2);
      expect(seenCorrections[1]).toContain("MODEL CORRECTION");
      expect(res.plan).not.toBeNull();
      const spec = parseAndNormalizeGenUiAppSpec(res.plan!.newNodes[0].genUiApp);
      expect(spec).not.toBeNull();
      expect(spec!.inputs.map((i) => i.key).join(",")).not.toMatch(/leverage|ltv|borrow/i);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("sanitizes degenerate USDC/USDC & USDC + USDC LP steps at SSOT, prevents SOL mint leak, and cleans LLM toggle labels", () => {
    // 1. Degenerate LP step sanitized inside buildExecutionFlowFromGenUi
    const badLpSpec: GenUiAppSpec = {
      version: "1.0",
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

    const normalized = parseAndNormalizeGenUiAppSpec(badLpSpec)!;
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
