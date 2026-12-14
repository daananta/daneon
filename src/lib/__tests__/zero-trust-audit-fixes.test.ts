import { PAXG_POOL as priceOfGold } from "./helpers/pbt-strategy-ir-arbs";
import { describe, expect, it } from "vitest";
import { buildGenUiMarketContext, evaluateGenUiApp } from "@/lib/genui-engine";
import {
  localizeGenUiSpecForLocale,
  localizeGenUiTitle,
} from "@/lib/genui/localize-spec";
import {
  buildStarterFallbackIR,
  compileStrategyIR,
  validateStrategyIR,
} from "@/lib/strategy-ir";
import type { SolanaPool } from "@/lib/types";

const MOCK_SOL_POOL: SolanaPool = {
  address: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
  name: "SOL / USDC",
  baseSymbol: "SOL",
  quoteSymbol: "USDC",
  baseMint: "So11111111111111111111111111111111111111112",
  quoteMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  priceUsd: 60.5,
  priceChange24h: 3.2,
  volume24hUsd: 85_000_000,
  reserveUsd: 120_000_000,
  dexId: "orca",
  dexName: "Orca",
  feeTierBps: 4,
  fdvUsd: 45_000_000_000,
  buys24h: 42000,
  sells24h: 39000,
  poolCreatedAt: "2023-01-01T00:00:00Z",
  estimatedBaseApr: 45,
  healthScore: 95,
  healthLabel: "Strong",
  geckoTerminalUrl:
    "https://www.geckoterminal.com/solana/pools/Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
  jupiterSwapUrl: "https://jup.ag",
  isSolPaired: false,
};

describe("Zero-Trust Visual & Interaction Audit Regression Tests", () => {
  it("D4: marks wantsBacktest90d on both VI and EN 90-day historical backtest starter prompts", () => {
    expect(
      buildStarterFallbackIR(
        "Backtest 90 ngày lịch sử thật CoinGecko Pro cho chiến lược LP SOL/USDC ±15% vốn $5,000 so với giữ Spot HODL",
      ).wantsBacktest90d,
    ).toBe(true);
    expect(
      buildStarterFallbackIR(
        "Run a real 90-day CoinGecko Pro historical backtest comparing $5,000 SOL/USDC ±15% CLMM LP vs Spot HODL",
      ).wantsBacktest90d,
    ).toBe(true);
  });

  it("D5: compiles a capital-conserving Single-Source-of-Truth 60/40 Spot+LP strategy cleanly", () => {
    const ir = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 5_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -30, maxPct: 40 },
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [
        { id: "spot_sol", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 60 } },
        { id: "lp_sol", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, funding: { source: "wallet", weightPct: 40 } },
      ],
    }).ir!;
    const res = compileStrategyIR(ir, {
      pools: [MOCK_SOL_POOL],
      primaryPool: MOCK_SOL_POOL,
      risk: null,
      jupiter: null,
      volatility: null,
    });
    expect(res.spec.mathAudit?.verified).toBe(true);
    const ev = evaluateGenUiApp(res.spec, undefined, buildGenUiMarketContext(MOCK_SOL_POOL));
    expect(ev.formulaErrors).toEqual([]);
    expect(ev.computed.bud_spot_sol).toBeCloseTo(3_000, 1);
    expect(ev.computed.bud_lp_sol).toBeCloseTo(2_000, 1);

    const spotStep = ev.executionSteps.find((s) => s.id === "step_spot_sol");
    const prepStep = ev.executionSteps.find((s) => s.id === "step_prep_lp_sol");
    const lpStep = ev.executionSteps.find((s) => s.id === "step_lp_sol");
    expect(spotStep?.active).toBe(true);
    expect(spotStep!.amountUsd).toBeCloseTo(3_000, 1);
    expect(prepStep?.active).toBe(true);
    expect(prepStep?.feedsLpStepId).toBe("step_lp_sol");
    expect(lpStep?.active).toBe(true);
    expect(lpStep!.amountUsd).toBeCloseTo(2_000, 1);
  });

  it("D5: dynamically compiles arbitrary 3-branch Spot + LP + PAXG split without hardcoding", () => {
    const ir = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 8_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 60,
      shockRange: { minPct: -30, maxPct: 40 },
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [
        { id: "spot_sol", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 50 } },
        { id: "lp_sol", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 25, funding: { source: "wallet", weightPct: 30 } },
        { id: "spot_paxg", kind: "spot", asset: "PAXG", funding: { source: "wallet", weightPct: 20 } },
      ],
    }).ir!;
    const res = compileStrategyIR(ir, {
      pools: [MOCK_SOL_POOL, priceOfGold],
      primaryPool: MOCK_SOL_POOL,
      risk: null,
      jupiter: null,
      volatility: null,
    });
    const ev = evaluateGenUiApp(res.spec, undefined, buildGenUiMarketContext(MOCK_SOL_POOL));
    expect(ev.formulaErrors).toEqual([]);
    expect(ev.computed.bud_spot_sol).toBeCloseTo(4_000, 1);
    expect(ev.computed.bud_lp_sol).toBeCloseTo(2_400, 1);
    expect(ev.computed.bud_spot_paxg).toBeCloseTo(1_600, 1);
    const paxgStep = ev.executionSteps.find((s) => s.id === "step_spot_paxg");
    expect(paxgStep?.active).toBe(true);
    expect(paxgStep!.amountUsd).toBeCloseTo(1_600, 1);
  });

  it("D12: translates dynamic GenUI titles, sliders, and notes cleanly VI -> EN without stray 'Verdict'", () => {
    expect(localizeGenUiTitle("Danh mục $4,000: JUP + NVDAx + USDC", "en")).toBe(
      "Portfolio $4,000: JUP + NVDAx + USDC",
    );
    expect(localizeGenUiTitle("Chiến lược SOL", "en")).toBe("SOL Strategy Model");

    const ir = validateStrategyIR({
      mode: "token-audit",
      locale: "vi",
      capital: { amount: 2_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -30, maxPct: 50 },
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [{ id: "buy_sol", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 100 }, stopLossPct: 15, takeProfitPct: 35 }],
    }).ir!;
    const verdictSpec = compileStrategyIR(ir, {
      pools: [MOCK_SOL_POOL],
      primaryPool: MOCK_SOL_POOL,
      risk: null,
      jupiter: null,
      volatility: null,
    }).spec;
    expect(verdictSpec.notes).toBe("1 USDC = $1 (giả định)");
    expect(verdictSpec.notes).not.toMatch(/Jupiter|Phán quyết|Verdict/i);
    const localizedEn = localizeGenUiSpecForLocale(
      {
        ...verdictSpec,
        notes:
          "Phán quyết 6 tiêu chí từ CoinGecko Pro, Solana RPC và trượt giá thực Jupiter (quy đổi tham khảo 1 USD ≈ 25,400 VND).",
      },
      "en",
    );
    expect(localizedEn.notes).toBe(
      "6-criteria verdict from CoinGecko Pro, Solana RPC, and live Jupiter slippage.",
    );
    expect(localizedEn.notes).not.toContain("6 tiêu chí");
    expect(localizedEn.notes).not.toMatch(/VND\)\.\s*Verdict$/);
    expect(localizeGenUiTitle("Tỷ trọng LP SOL/USDC (%)", "en")).toBe("SOL/USDC LP Share (%)");
    expect(localizeGenUiTitle("Biên dưới khung LP (-%)", "en")).toBe("LP Lower Bound (-%)");
    expect(localizeGenUiTitle("Biến động giá SOL (%)", "en")).toBe("SOL Price Shock (%)");
    expect(localizeGenUiTitle("Vốn LP SOL/USDC", "en")).toBe("SOL/USDC LP Capital");
    expect(localizeGenUiTitle("Tỷ lệ nạp vốn LP V3 (SOL + USDC)", "en")).toBe("V3 LP Capital Split (SOL + USDC)");
    expect(localizeGenUiTitle("Phần SOL nạp LP", "en")).toBe("SOL LP Deposit");
  });
});
