import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAgentGenUi } from "../agent-genui";
import { buildGenUiMarketContext, evaluateGenUiApp, formatGenUiValue } from "../genui-engine";
import { cachePools, poolMetadataCache } from "../genui/tools";
import type { AgentGenUiResponse } from "../genui/types";
import { readIntent } from "../harness/intent";
import { mismatch } from "../harness/intent-check";
import { clearHarnessSessionsForTest } from "../harness/session-store";
import { buildStarterFallbackIR } from "../strategy-ir";
import type { SolanaPool } from "../types";
import { PAXG_POOL, SOL_POOL } from "./helpers/pbt-strategy-ir-arbs";

vi.mock("../coingecko", async () => {
  const actual = await vi.importActual<typeof import("../coingecko")>("../coingecko");
  return {
    ...actual,
    fetchSolanaPools: vi.fn(),
    fetchPoolOhlcv90d: vi.fn(),
  };
});

import { fetchPoolOhlcv90d, fetchSolanaPools } from "../coingecko";

const mockedFetchSolanaPools = vi.mocked(fetchSolanaPools);
const mockedFetchPoolOhlcv90d = vi.mocked(fetchPoolOhlcv90d);

const ORCA_SOL_POOL: SolanaPool = {
  ...SOL_POOL,
  address: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
  name: "SOL / USDC",
  dexId: "orca",
  dexName: "Orca",
  feeTierBps: 4,
  reserveUsd: 18_500_000,
  volume24hUsd: 24_000_000,
  healthScore: 92,
  suspiciousFlags: [],
  clmmObservation: {
    source: "solana-rpc",
    venue: "orca",
    address: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
    baseMint: SOL_POOL.baseMint,
    quoteMint: SOL_POOL.quoteMint,
    slot: 310_000_000,
    observedAt: Date.now(),
  },
};

const RAYDIUM_SOL_POOL: SolanaPool = {
  ...SOL_POOL,
  address: "3ucNos4NbumPLZNWztqGHNFFgkHeRMBQAVemeeomsUxv",
  name: "SOL / USDC",
  dexId: "raydium-clmm",
  dexName: "Raydium CLMM",
  feeTierBps: 4,
  reserveUsd: 22_000_000,
  volume24hUsd: 31_000_000,
  healthScore: 94,
  suspiciousFlags: [],
  clmmObservation: {
    source: "solana-rpc",
    venue: "raydium",
    address: "3ucNos4NbumPLZNWztqGHNFFgkHeRMBQAVemeeomsUxv",
    baseMint: SOL_POOL.baseMint,
    quoteMint: SOL_POOL.quoteMint,
    slot: 310_000_001,
    observedAt: Date.now(),
  },
};

const CLEAN_PAXG_POOL: SolanaPool = {
  ...PAXG_POOL,
  reserveUsd: 4_200_000,
  volume24hUsd: 1_500_000,
  healthScore: 88,
  suspiciousFlags: [],
};

function makeFreshCandles(price: number, count = 45) {
  const nowSec = Math.floor(Date.now() / 1000);
  return Array.from({ length: count }, (_, i) => {
    const t = nowSec - (count - i) * 86_400;
    const p = Number((price * (1 + Math.sin(i / 5) * 0.03)).toFixed(4));
    return {
      timestamp: t,
      dateLabel: new Date(t * 1000).toISOString().slice(0, 10),
      open: p,
      high: Number((p * 1.02).toFixed(4)),
      low: Number((p * 0.98).toFixed(4)),
      close: p,
      volume: 1_000_000,
    };
  });
}

const chainPromptEn =
  "Stake 10 SOL via Jito, borrow USDC on Kamino at 25% LTV, Orca LP ±10% for 60 days";
const base = {
  activePoolAddress: ORCA_SOL_POOL.address,
  locale: "en" as const,
  currentGraph: { nodes: [], edges: [] },
};
const appNode = (r: AgentGenUiResponse) => r.nextGraph.nodes.find((n) => n.genUiApp)!;
const follow = (r: AgentGenUiResponse, locale: "en" | "vi" = "en") => ({
  ...base,
  locale,
  sessionId: r.sessionId,
  currentGraph: r.nextGraph,
  selectedNodeId: appNode(r).id,
});

const fakeFetch = vi.fn<typeof fetch>();

beforeEach(() => {
  clearHarnessSessionsForTest();
  poolMetadataCache.clear();
  cachePools([ORCA_SOL_POOL, RAYDIUM_SOL_POOL, CLEAN_PAXG_POOL]);
  vi.stubEnv("LLM_API_KEY", "");
  vi.stubEnv("DEEPSEEK_API_KEY", "");
  vi.stubGlobal(
    "fetch",
    fakeFetch.mockReset().mockImplementation(async () => Response.json({}, { status: 503 })),
  );
  mockedFetchSolanaPools.mockReset().mockImplementation(async (_q, preset) => {
    if (preset === "rwa") {
      return { pools: [CLEAN_PAXG_POOL], source: "coingecko-pro", stale: false };
    }
    // Deliberately put Raydium FIRST and Orca SECOND to prove preferredDex is honored!
    return {
      pools: [RAYDIUM_SOL_POOL, ORCA_SOL_POOL],
      source: "coingecko-pro",
      stale: false,
    };
  });
  mockedFetchPoolOhlcv90d.mockReset().mockImplementation(async (poolAddress) => {
    const price = poolAddress === CLEAN_PAXG_POOL.address ? CLEAN_PAXG_POOL.priceUsd : ORCA_SOL_POOL.priceUsd;
    return {
      candles: makeFreshCandles(price),
      source: "coingecko-pro",
      stale: false,
    };
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  poolMetadataCache.clear();
});

describe("Bug 1 regression: loss-budget strategy with explicit LP DEX venue", () => {
  const step7ViPrompt = "Đầu tư 3000 USDC vào LP SOL/USDC trên Orca, lỗ tối đa 300 USD trong 30 ngày";
  const step7EnPrompt = "Invest 3000 USDC into SOL/USDC LP on Raydium with max loss 300 USD for 30 days";

  it("accepts loss-budget prompt naming Orca and binds the verified Orca SOL/USDC pool", async () => {
    const intent = readIntent(step7ViPrompt, "vi");
    const starter = buildStarterFallbackIR(step7ViPrompt, "vi");
    expect(starter).toMatchObject({
      mode: "strategy",
      capital: { amount: 3000, symbol: "USDC" },
      maxLossUsd: 300,
      horizonDays: 30,
      legs: [],
    });
    expect(mismatch(intent, starter)).toBeUndefined();

    const res = await runAgentGenUi({ ...base, locale: "vi", prompt: step7ViPrompt });
    expect(res.action).toBe("replace");
    expect(res.mathAudit?.verified).toBe(true);
    const node = appNode(res);
    const lpStep = node.genUiApp?.executionSteps?.find((s) => s.action === "lp");
    expect(lpStep?.protocol).toBe("orca");
    expect(lpStep?.poolAddress).toBe(ORCA_SOL_POOL.address);
    expect(node.genUiValues).toMatchObject({ capitalUsd: 3000, maxLossBudgetUsd: 300, horizonDays: 30 });
  });

  it("also succeeds on forceLlmRetry when LLM returns standard empty-legs loss-budget StrategyIR", async () => {
    vi.stubEnv("LLM_API_KEY", "fixture");
    const llmIr = {
      mode: "strategy",
      locale: "vi",
      title: "LP SOL/USDC Orca trần lỗ 300 USD",
      capital: { amount: 3000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -30, maxPct: 30 },
      maxLossUsd: 300,
      crashShockPct: -30,
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [],
    };
    fakeFetch.mockResolvedValueOnce(
      Response.json({ choices: [{ message: { content: JSON.stringify(llmIr) } }] }),
    );
    const res = await runAgentGenUi({
      ...base,
      locale: "vi",
      prompt: step7ViPrompt,
      forceLlmRetry: true,
    });
    expect(res.action).toBe("replace");
    expect(res.plannerSource).toBe("llm");
    expect(res.mathAudit?.verified).toBe(true);
    expect(appNode(res).genUiApp?.executionSteps?.find((s) => s.action === "lp")?.protocol).toBe("orca");
  });

  it("honors Raydium when requested even if Orca is listed first", async () => {
    mockedFetchSolanaPools.mockImplementation(async (_q, preset) => {
      if (preset === "rwa") return { pools: [CLEAN_PAXG_POOL], source: "coingecko-pro", stale: false };
      return { pools: [ORCA_SOL_POOL, RAYDIUM_SOL_POOL], source: "coingecko-pro", stale: false };
    });
    const res = await runAgentGenUi({ ...base, locale: "en", prompt: step7EnPrompt });
    expect(res.action).toBe("replace");
    const lpStep = appNode(res).genUiApp?.executionSteps?.find((s) => s.action === "lp");
    expect(lpStep?.protocol).toBe("raydium");
    expect(lpStep?.poolAddress).toBe(RAYDIUM_SOL_POOL.address);
  });

  it("fails closed when the requested LP DEX has no clean verified CLMM SOL/USDC pool", async () => {
    const meteoraPrompt = "Đầu tư 3000 USDC vào LP SOL/USDC trên Meteora, lỗ tối đa 300 USD trong 30 ngày";
    const res = await runAgentGenUi({ ...base, locale: "vi", prompt: meteoraPrompt });
    expect(res.action).toBe("reply");
    expect(res.nextGraph).toEqual(base.currentGraph);
  });

  it("honors banned LP DEX in loss-budget requests by avoiding the banned venue", async () => {
    mockedFetchSolanaPools.mockImplementation(async (_q, preset) => {
      if (preset === "rwa") return { pools: [CLEAN_PAXG_POOL], source: "coingecko-pro", stale: false };
      return { pools: [ORCA_SOL_POOL, RAYDIUM_SOL_POOL], source: "coingecko-pro", stale: false };
    });
    const noOrcaPrompt = "Đầu tư 3000 USDC vào LP SOL/USDC, không dùng Orca, lỗ tối đa 300 USD trong 30 ngày";
    const res = await runAgentGenUi({ ...base, locale: "vi", prompt: noOrcaPrompt });
    expect(res.action).toBe("replace");
    expect(appNode(res).genUiApp?.executionSteps?.find((s) => s.action === "lp")?.protocol).toBe("raydium");
  });

  it("still rejects non-LP protocols, multiple LP DEXes, and non-SOL target tokens in loss-budget prompts", () => {
    const baseLossIr = buildStarterFallbackIR(step7ViPrompt, "vi");
    expect(
      mismatch(readIntent("$3,000 kiếm dòng tiền 30 ngày, lỗ tối đa $300", "vi"), baseLossIr),
    ).toBeUndefined();
    expect(
      mismatch(readIntent("Đầu tư 3000 USDC gửi Kamino, lỗ tối đa 300 USD trong 30 ngày", "vi"), baseLossIr),
    ).toBe("protocol");
    expect(
      mismatch(readIntent("Đầu tư 3000 USDC vào LP SOL/USDC trên Orca hoặc Raydium, lỗ tối đa 300 USD trong 30 ngày", "vi"), baseLossIr),
    ).toBe("protocol");
    expect(
      mismatch(readIntent("Đầu tư 3000 USDC vào LP WIF/USDC trên Orca, lỗ tối đa 300 USD trong 30 ngày", "vi"), baseLossIr),
    ).toBe("asset");
  });
});

describe("Bug 2 regression: follow-up price shock edits (combined & standalone)", () => {
  it("applies both horizonDays and shockPct atomically on Step 5 prompt and restores both on Undo", async () => {
    const initial = await runAgentGenUi({ ...base, prompt: chainPromptEn });
    expect(initial.action).toBe("replace");
    expect(appNode(initial).genUiValues).toMatchObject({ horizonDays: 60, shockPct: 0, ltvPct: 25, rangePct: 10 });

    const revised = await runAgentGenUi({
      ...follow(initial, "en"),
      prompt: "Change horizon to 90 days and shock SOL by -25%",
    });
    expect(revised.action).toBe("update_genui");
    expect(revised.updatedNodeId).toBe(appNode(initial).id);
    expect(revised.llmCallsUsed).toBe(0);
    expect(revised.newlyAddedNodeIds).toEqual([]);
    expect(appNode(revised).genUiValues).toMatchObject({
      capitalQty: 10,
      horizonDays: 90,
      shockPct: -25,
      ltvPct: 25,
      rangePct: 10,
    });
    const ev = evaluateGenUiApp(
      appNode(revised).genUiApp!,
      appNode(revised).genUiValues,
      buildGenUiMarketContext(ORCA_SOL_POOL),
    );
    expect(revised.reply).toContain("90 days");
    expect(revised.reply).toContain("SOL -25%");
    expect(revised.reply).toContain(formatGenUiValue(ev.scope.netPnlUsd, "usd_signed"));

    const undone = await runAgentGenUi({ ...follow(revised, "en"), prompt: "Undo" });
    expect(undone.action).toBe("update_genui");
    expect(appNode(undone).genUiValues).toMatchObject({ horizonDays: 60, shockPct: 0, ltvPct: 25, rangePct: 10 });
  });

  it("supports Vietnamese combined horizon + shock edit and standalone shock edits (including widening bounds)", async () => {
    const initial = await runAgentGenUi({ ...base, prompt: chainPromptEn });

    const viCombined = await runAgentGenUi({
      ...follow(initial, "vi"),
      prompt: "Đổi kỳ hạn sang 90 ngày và sốc giá SOL -25%",
    });
    expect(viCombined.action).toBe("update_genui");
    expect(appNode(viCombined).genUiValues).toMatchObject({ horizonDays: 90, shockPct: -25 });

    const standalone = await runAgentGenUi({
      ...follow(viCombined, "en"),
      prompt: "Shock SOL by -40%",
    });
    expect(standalone.action).toBe("update_genui");
    expect(appNode(standalone).genUiValues).toMatchObject({ horizonDays: 90, shockPct: -40 });
    expect(appNode(standalone).genUiApp?.inputs.find((i) => i.key === "shockPct")?.min).toBe(-40);

    const reset = await runAgentGenUi({
      ...follow(standalone, "en"),
      prompt: "Reset shock to 0%",
    });
    expect(reset.action).toBe("update_genui");
    expect(appNode(reset).genUiValues).toMatchObject({ horizonDays: 90, shockPct: 0 });
  });

  it("fails closed on wrong asset, out-of-range shock, unsigned shock, or two structural edits without silently dropping shock", async () => {
    const initial = await runAgentGenUi({ ...base, prompt: chainPromptEn });
    const rejectedPrompts = [
      "Change horizon to 90 days and shock BONK by -25%",
      "Change horizon to 90 days and shock SOL by -99%",
      "Change horizon to 90 days and shock SOL by 25%",
      "Shock SOL by 25%",
      "Shock BONK by -25%",
      "Change horizon to 90 days and LTV to 20%",
    ];
    for (const prompt of rejectedPrompts) {
      const res = await runAgentGenUi({ ...follow(initial, "en"), prompt });
      expect(res.action, prompt).toBe("reply");
      expect(res.nextGraph, prompt).toEqual(initial.nextGraph);
      expect(appNode(res).genUiValues, prompt).toMatchObject({ horizonDays: 60, shockPct: 0 });
      expect(res.llmCallsUsed, prompt).toBe(0);
    }

    // Read-only what-if question must STILL leave sliders unchanged
    const whatIf = await runAgentGenUi({ ...follow(initial, "en"), prompt: "What if SOL drops 25%?" });
    expect(whatIf.action).toBe("reply");
    expect(whatIf.reply).toContain("SOL -25%");
    expect(appNode(whatIf).genUiValues).toMatchObject({ horizonDays: 60, shockPct: 0 });
  });
});
