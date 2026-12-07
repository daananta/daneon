import { describe, expect, it } from "vitest";
import {
  buildGenUiMarketContext,
  evaluateGenUiApp,
} from "@/lib/genui-engine";
import { hasHistoricalBacktestRequest } from "@/lib/genui/intent";
import {
  localizeGenUiSpecForLocale,
  localizeGenUiTitle,
} from "@/lib/genui/localize-spec";
import {
  buildMultiBranchAllocationFallbackSpec,
  buildQuickVerdictGenUiSpec,
} from "@/lib/genui/presets";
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
  it("D4: matches both VI and EN 90-day historical backtest prompts accurately", () => {
    expect(
      hasHistoricalBacktestRequest(
        "Backtest 90 ngày lịch sử thật CoinGecko Pro cho chiến lược LP SOL/USDC ±15% vốn $5,000 so với giữ Spot HODL",
      ),
    ).toBe(true);
    expect(
      hasHistoricalBacktestRequest(
        "Run a real 90-day CoinGecko Pro historical backtest comparing $5,000 SOL/USDC ±15% CLMM LP vs Spot HODL",
      ),
    ).toBe(true);
    expect(
      hasHistoricalBacktestRequest("Backtest SOL LP ±15% for 90 days"),
    ).toBe(true);
  });

  it("D5: synthesizes a capital-conserving Single-Source-of-Truth Spot+LP fallback spec for 60/40 prompts", () => {
    const res = buildMultiBranchAllocationFallbackSpec({
      prompt:
        "Chia $5,000: 60% mua Spot SOL và 40% gửi LP SOL/USDC khung ±15% trong 30 ngày, dựng bảng tính và chuỗi thực thi",
      pool: MOCK_SOL_POOL,
      capitalUsd: 5_000,
      rangeMinPct: -15,
      rangeMaxPct: 15,
      horizonDays: 30,
      isVi: true,
    });

    expect(res.spec.mathAudit?.verified).toBe(true);
    expect(res.spec.executionSteps?.length).toBeGreaterThanOrEqual(2);

    const ctx = buildGenUiMarketContext(MOCK_SOL_POOL);
    const ev = evaluateGenUiApp(res.spec, undefined, ctx);
    expect(ev.formulaErrors).toEqual([]);
    expect(ev.computed.spotCapUsd).toBeCloseTo(3_000, 1);
    expect(ev.computed.lpCapUsd).toBeCloseTo(2_000, 1);
    expect(ev.computed.reserveCapUsd).toBeCloseTo(0, 1);

    // Spot leg ($3,000) + exact V3 LP prep leg (~$928, linked via feedsLpStepId) + LP ($2,000)
    const spotStep = ev.executionSteps.find((s) => s.id === "step_swap_spot");
    const prepStep = ev.executionSteps.find((s) => s.id === "step_swap_lp_prep");
    const lpStep = ev.executionSteps.find((s) => s.id === "step_open_lp");
    expect(spotStep?.active).toBe(true);
    expect(spotStep!.amountUsd).toBeCloseTo(3_000, 1);
    expect(prepStep?.active).toBe(true);
    expect(prepStep?.feedsLpStepId).toBe("step_open_lp");
    expect(prepStep!.amountUsd).toBeGreaterThan(850);
    expect(prepStep!.amountUsd).toBeLessThan(1_050);
    expect(lpStep?.active).toBe(true);
    expect(lpStep!.amountUsd).toBeCloseTo(2_000, 1);

    // Zero-reserve step auto-hides via conditionFormula
    const reserveStep = ev.executionSteps.find((s) => s.id === "step_hold_reserve");
    expect(reserveStep?.active).toBe(false);
  });

  it("D5: dynamically handles arbitrary 3-branch Spot + LP + PAXG split without hardcoding", () => {
    const res = buildMultiBranchAllocationFallbackSpec({
      prompt:
        "Chia $8,000: 50% Spot SOL, 30% LP Orca khung -15% đến +25%, 20% Vàng PAXG trong 60 ngày",
      pool: MOCK_SOL_POOL,
      capitalUsd: 8_000,
      rangeMinPct: -15,
      rangeMaxPct: 25,
      horizonDays: 60,
      isVi: true,
    });

    const ctx = buildGenUiMarketContext(MOCK_SOL_POOL);
    const ev = evaluateGenUiApp(res.spec, undefined, ctx);
    expect(ev.formulaErrors).toEqual([]);
    expect(ev.computed.spotCapUsd).toBeCloseTo(4_000, 1);
    expect(ev.computed.lpCapUsd).toBeCloseTo(2_400, 1);
    expect(ev.computed.reserveCapUsd).toBeCloseTo(1_600, 1);

    const paxgStep = ev.executionSteps.find((s) => s.id === "step_swap_paxg");
    expect(paxgStep?.active).toBe(true);
    expect(paxgStep!.amountUsd).toBeCloseTo(1_600, 1);
  });

  it("D12: translates dynamic GenUI titles, sliders, and notes cleanly VI -> EN without stray 'Verdict'", () => {
    expect(localizeGenUiTitle("Danh mục $4,000: JUP + NVDAx + USDC", "en")).toBe(
      "Portfolio $4,000: JUP + NVDAx + USDC",
    );
    expect(localizeGenUiTitle("Chiến lược SOL", "en")).toBe("SOL Strategy Model");

    const verdictSpec = buildQuickVerdictGenUiSpec({
      pool: MOCK_SOL_POOL,
      capitalUsd: 2_000,
      isVi: true,
    });
    expect(verdictSpec.notes).toBeUndefined();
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

    // Also verify persisted VI Backtest / Spot+LP phrases translate cleanly to EN
    expect(localizeGenUiTitle("Tỷ trọng LP SOL/USDC (%)", "en")).toBe(
      "SOL/USDC LP Share (%)",
    );
    expect(localizeGenUiTitle("Biên dưới khung LP (-%)", "en")).toBe(
      "LP Lower Bound (-%)",
    );
    expect(localizeGenUiTitle("Biến động giá SOL (%)", "en")).toBe(
      "SOL Price Shock (%)",
    );
    expect(localizeGenUiTitle("Vốn LP SOL/USDC", "en")).toBe(
      "SOL/USDC LP Capital",
    );
    expect(localizeGenUiTitle("Tỷ lệ nạp vốn LP V3 (SOL + USDC)", "en")).toBe(
      "V3 LP Capital Split (SOL + USDC)",
    );
    expect(localizeGenUiTitle("Phần SOL nạp LP", "en")).toBe("SOL LP Deposit");
  });
});
