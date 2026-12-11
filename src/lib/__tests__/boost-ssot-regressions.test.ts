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
  buildCrossAssetSpotVsLpSpec,
  detectBespokeGenUiFallback,
} from "@/lib/genui/presets";
import { groundShockRowUpdateReply } from "@/lib/genui/element-patch";
import {
  resolveSpecCoupledPool,
  type GenUiAppSpec,
} from "@/lib/genui-engine";
import {
  buildSafePriceMap,
  isTrustedPoolForBaseSymbol,
  selectBestPoolForSymbol,
} from "@/lib/genui/tools";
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
