import { describe, expect, it } from "vitest";
import {
  buildPinnedElementEditPrompt,
  getQuickCommentSuggestions,
  toPinnedElementContext,
  tryApplyLocalGenUiPatch,
  type PinnedGenUiTarget,
} from "@/lib/genui/element-patch";
import { compileStrategyIR, validateStrategyIR } from "@/lib/strategy-ir";
import type { SolanaPool } from "@/lib/types";

function makeTestClmmSpec(pool: SolanaPool) {
  const ir = validateStrategyIR({
    mode: "strategy",
    locale: "vi",
    capital: { amount: 5000, denomination: "usd", symbol: "USDC" },
    horizonDays: 30,
    shockRange: { minPct: -30, maxPct: 40 },
    wantsBacktest90d: false,
    leverageAllowed: false,
    legs: [
      { id: "lp_sol", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, funding: { source: "wallet", weightPct: 100 } },
    ],
  }).ir!;
  return compileStrategyIR(ir, { pools: [pool], primaryPool: pool, risk: null, jupiter: null, volatility: null }).spec;
}

const SOL_POOL: SolanaPool = {
  address: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
  name: "SOL / USDC",
  baseSymbol: "SOL",
  quoteSymbol: "USDC",
  baseMint: "So11111111111111111111111111111111111111112",
  quoteMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  dexId: "orca",
  dexName: "Orca",
  priceUsd: 60.5,
  priceChange24h: 1.1,
  volume24hUsd: 68_000_000,
  reserveUsd: 14_500_000,
  fdvUsd: 35_000_000_000,
  buys24h: 12_000,
  sells24h: 11_500,
  poolCreatedAt: "2023-01-01T00:00:00Z",
  feeTierBps: 4,
  estimatedBaseApr: 110,
  healthScore: 95,
  healthLabel: "Strong",
  isSolPaired: false,
  geckoTerminalUrl: "https://www.geckoterminal.com/solana/pools/test",
  jupiterSwapUrl: "https://jup.ag/swap/USDC-SOL",
};

describe("Inspect-to-Edit element-patch engine", () => {
  it("adds and removes shock table rows instantaneously in 0ms while keeping AST verified", () => {
    const spec = makeTestClmmSpec(SOL_POOL);
    const tableIdx = spec.widgets.findIndex((w) => w.type === "scenario-table");
    expect(tableIdx).toBeGreaterThanOrEqual(0);
    const tableTarget: PinnedGenUiTarget = {
      id: `widget:${tableIdx}`,
      kind: "scenario-table",
      widgetIndex: tableIdx,
      label: "Sốc giá SOL",
      shortTypeLabel: "Bảng sốc giá",
      contextSnippet: "{}",
    };

    const addRes = tryApplyLocalGenUiPatch(
      spec,
      tableTarget,
      "Thêm mốc -45% và +80%",
      SOL_POOL,
      true,
    );
    expect(addRes.applied).toBe(true);
    if (addRes.applied) {
      const updatedTable = addRes.nextSpec.widgets[tableIdx];
      expect(updatedTable.type).toBe("scenario-table");
      if (updatedTable.type === "scenario-table") {
        expect(updatedTable.rowValues).toContain(-45);
        expect(updatedTable.rowValues).toContain(80);
        // Sorted ascending
        for (let i = 1; i < updatedTable.rowValues.length; i += 1) {
          expect(updatedTable.rowValues[i]).toBeGreaterThan(updatedTable.rowValues[i - 1]);
        }
      }
      expect(addRes.nextSpec.mathAudit?.verified).toBe(true);

      // Now remove +80%
      const rmRes = tryApplyLocalGenUiPatch(
        addRes.nextSpec,
        tableTarget,
        "Xóa dòng +80%",
        SOL_POOL,
        true,
      );
      expect(rmRes.applied).toBe(true);
      if (rmRes.applied) {
        const afterRm = rmRes.nextSpec.widgets[tableIdx];
        if (afterRm.type === "scenario-table") {
          expect(afterRm.rowValues).not.toContain(80);
          expect(afterRm.rowValues).toContain(-45);
        }
      }
    }
  });

  it("escalates complex formula/column requests (e.g. VND column or stop-loss line) to LLM update_genui", () => {
    const spec = makeTestClmmSpec(SOL_POOL);
    const tableIdx = spec.widgets.findIndex((w) => w.type === "scenario-table");
    const tableTarget: PinnedGenUiTarget = {
      id: `widget:${tableIdx}`,
      kind: "scenario-table",
      widgetIndex: tableIdx,
      label: "Sốc giá SOL",
      shortTypeLabel: "Bảng sốc giá",
      contextSnippet: "{}",
    };

    expect(
      tryApplyLocalGenUiPatch(spec, tableTarget, "Thêm cột quy đổi VND (1 USD = 25,500)", SOL_POOL, true).applied,
    ).toBe(false);

    const chartIdx = spec.widgets.findIndex((w) => w.type === "chart");
    const chartTarget: PinnedGenUiTarget = {
      id: `widget:${chartIdx}`,
      kind: "chart",
      widgetIndex: chartIdx,
      label: "PnL so với giữ SOL",
      shortTypeLabel: "Biểu đồ",
      contextSnippet: "{}",
    };
    expect(
      tryApplyLocalGenUiPatch(spec, chartTarget, "Thêm đường cắt lỗ -15%", SOL_POOL, true).applied,
    ).toBe(false);
  });

  it("escalates v2 slider changes and preserves the source for chart and LP venue edits", () => {
    const spec = { ...makeTestClmmSpec(SOL_POOL), specId: "sim_lp" };

    const capInput = spec.inputs[0];
    const inputTarget: PinnedGenUiTarget = {
      id: `input:${capInput.key}`,
      kind: "input",
      inputKey: capInput.key,
      label: capInput.label,
      shortTypeLabel: "Thanh trượt",
      contextSnippet: "{}",
    };
    const doubled = tryApplyLocalGenUiPatch(
      spec,
      inputTarget,
      "Tăng giới hạn tối đa gấp đôi",
      SOL_POOL,
      true,
    );
    expect(doubled).toEqual({ applied: false });

    const chartIdx = spec.widgets.findIndex((w) => w.type === "chart");
    const chartTarget: PinnedGenUiTarget = {
      id: `widget:${chartIdx}`,
      kind: "chart",
      widgetIndex: chartIdx,
      label: "PnL",
      shortTypeLabel: "Biểu đồ",
      contextSnippet: "{}",
    };
    const expandedChart = tryApplyLocalGenUiPatch(
      spec,
      chartTarget,
      "Mở rộng trục X đến ±70%",
      SOL_POOL,
      true,
    );
    expect(expandedChart.applied).toBe(true);
    if (expandedChart.applied) {
      expect(expandedChart.nextSpec.strategySource).toEqual({
        ...spec.strategySource,
        chartRange: { [chartIdx]: { xMin: -70, xMax: 70 } },
      });
      const ch = expandedChart.nextSpec.widgets[chartIdx];
      expect(ch.type === "chart" ? ch.xMin : 0).toBe(-70);
      expect(ch.type === "chart" ? ch.xMax : 0).toBe(70);
    }

    const lpStep = spec.executionSteps?.find((s) => s.action === "lp");
    expect(lpStep).toBeDefined();
    if (lpStep) {
      const stepTarget: PinnedGenUiTarget = {
        id: `step:${lpStep.id}`,
        kind: "execution-step",
        stepId: lpStep.id,
        label: lpStep.title,
        shortTypeLabel: "Bước thực thi",
        contextSnippet: "{}",
      };
      const dexSwitched = tryApplyLocalGenUiPatch(
        spec,
        stepTarget,
        "Đổi sàn DEX sang Raydium",
        SOL_POOL,
        true,
      );
      expect(dexSwitched.applied).toBe(true);
      if (dexSwitched.applied) {
        const updatedStep = dexSwitched.nextSpec.executionSteps?.find((s) => s.id === lpStep.id);
        expect(updatedStep?.protocol).toBe("raydium");
        expect(dexSwitched.nextSpec.specId).toBe(spec.specId);
        expect(dexSwitched.nextSpec.strategySource).toMatchObject({
          planVersion: 2, ir: { legs: [{ kind: "clmm-lp", dex: "raydium" }] },
        });
      }
    }

    // Prompt + context serialization helpers
    const ctx = toPinnedElementContext("node_genui_1", inputTarget);
    expect(ctx.nodeId).toBe("node_genui_1");
    expect(ctx.inputKey).toBe(capInput.key);
    expect(buildPinnedElementEditPrompt(inputTarget, "Đổi bước nhảy 100", true)).toContain("Thanh trượt");
    expect(getQuickCommentSuggestions(inputTarget, true)).toEqual(["Đổi tên thành Vốn đầu tư", "Rút gọn nhãn"]);
    expect(getQuickCommentSuggestions(inputTarget, false)).toEqual(["Rename to Capital", "Shorten label"]);
  });
});
