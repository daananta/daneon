import { describe, expect, it } from "vitest";
import {
  GenUiAppSpecSchema,
  buildDcaLadderFallbackSpec,
  buildGenUiMarketContext,
  buildLeverageLpCashflowFallbackSpec,
  evaluateGenUiApp,
  evaluateSafeFormula,
  formatGenUiValue,
  parseAndNormalizeGenUiAppSpec,
} from "@/lib/genui-engine";
import type { SolanaPool } from "@/lib/types";

const SAMPLE_POOL: SolanaPool = {
  address: "pool-sol-usdc",
  name: "SOL / USDC",
  baseSymbol: "SOL",
  quoteSymbol: "USDC",
  baseMint: "So11111111111111111111111111111111111111112",
  quoteMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  dexId: "raydium-clmm",
  dexName: "Raydium CLMM",
  priceUsd: 180,
  priceChange24h: 4.5,
  volume24hUsd: 48_000_000,
  reserveUsd: 22_000_000,
  fdvUsd: 92_000_000_000,
  buys24h: 12_400,
  sells24h: 11_100,
  poolCreatedAt: "2024-01-01T00:00:00Z",
  feeTierBps: 25,
  estimatedBaseApr: 68.4,
  healthScore: 91,
  healthLabel: "Strong",
  isSolPaired: true,
  geckoTerminalUrl: "https://www.geckoterminal.com/solana/pools/pool-sol-usdc",
  jupiterSwapUrl: "https://jup.ag/swap/USDC-SOL",
};

describe("evaluateSafeFormula", () => {
  it("evaluates arithmetic, precedence, right-associative power, comparisons, logic, and ternary", () => {
    expect(evaluateSafeFormula("2 + 3 * 4 - 5 / 2", {})).toEqual({ value: 11.5, ok: true });
    expect(evaluateSafeFormula("2 ^ 3 ^ 2", {})).toEqual({ value: 512, ok: true });
    expect(evaluateSafeFormula("-3 ^ 2", {})).toEqual({ value: -9, ok: true });
    expect(evaluateSafeFormula("(-3) ^ 2 + 2 ^ -3", {})).toEqual({ value: 9.125, ok: true });
    expect(evaluateSafeFormula("!0 && (5 >= 5) && (3 != 4) && !(2 > 3)", {})).toEqual({ value: 1, ok: true });
    expect(evaluateSafeFormula("a < 0 ? -1 : a == 0 ? 0 : 1", { a: 5 })).toEqual({ value: 1, ok: true });
    expect(evaluateSafeFormula("a < 0 ? -1 : a == 0 ? 0 : 1", { a: 0 })).toEqual({ value: 0, ok: true });
    expect(evaluateSafeFormula("17 % 5", {})).toEqual({ value: 2, ok: true });
  });

  it("supports all 14 safe built-ins and normalizes LLM slip-ups", () => {
    expect(evaluateSafeFormula("= Math.max(1, 5, 2) + 2 ** 3", {})).toEqual({ value: 13, ok: true });
    expect(evaluateSafeFormula("Math.min(4, 2) + Math.abs(-3) + Math.sqrt(16)", {})).toEqual({ value: 9, ok: true });
    expect(evaluateSafeFormula("Math.pow(2, 4) + Math.floor(2.9) + Math.ceil(2.1)", {})).toEqual({ value: 21, ok: true });
    expect(evaluateSafeFormula("Math.round(3.456, 2)", {})).toEqual({ value: 3.46, ok: true });
    expect(evaluateSafeFormula("round(Math.log(Math.exp(3)))", {})).toEqual({ value: 3, ok: true });
    expect(evaluateSafeFormula("clamp(150, 0, 100) + clamp(-10, 0, 100)", {})).toEqual({ value: 100, ok: true });
    expect(evaluateSafeFormula("if(x > 10, pct(25, 200), safeDiv(10, 4))", { x: 20 })).toEqual({ value: 12.5, ok: true });
    expect(evaluateSafeFormula("if(x > 10, pct(25, 200), safeDiv(10, 4))", { x: 5 })).toEqual({ value: 2.5, ok: true });
  });

  it("returns finite 0 and explicit domainWarnings for division/modulo by zero and non-finite outputs", () => {
    expect(evaluateSafeFormula("10 / 0", {})).toEqual({
      value: 0,
      ok: true,
      domainWarnings: ["Division by zero"],
    });
    expect(evaluateSafeFormula("10 % 0", {})).toEqual({
      value: 0,
      ok: true,
      domainWarnings: ["Modulo by zero"],
    });
    expect(evaluateSafeFormula("safeDiv(10, 0) + pct(5, 0)", {})).toEqual({ value: 0, ok: true });
    expect(evaluateSafeFormula("sqrt(-9) + log(0) + log(-5)", {})).toEqual({
      value: 0,
      ok: true,
      domainWarnings: [
        "sqrt() negative domain error",
        "log() non-positive domain error",
      ],
    });
    const overflow = evaluateSafeFormula("exp(1000) + pow(10, 400) + pow(-2, 0.5)", {});
    expect(overflow.value).toBe(0);
    expect(overflow.ok).toBe(true);
    expect(overflow.domainWarnings?.length).toBeGreaterThanOrEqual(2);
  });

  it("enforces security blocks, token limit (300), and AST depth limit (40)", () => {
    const blocked = [
      "a.b",
      "Math.random()",
      "1.2.3",
      "'secret'",
      '"secret"',
      "`secret`",
      "1; 2",
      "x = 5",
      "=x = 5",
      "constructor",
      "prototype",
      "__proto__",
      "window",
      "globalThis",
      "process",
      "toString",
      "unknownFn(1)",
      "",
    ];
    for (const expr of blocked) {
      const res = evaluateSafeFormula(expr, { a: 1, x: 2, constructor: 9 });
      expect(res.ok, `expected "${expr}" to be rejected`).toBe(false);
      expect(res.value).toBe(0);
    }

    const tooManyTokens = "1 + ".repeat(155) + "1"; // 311 tokens > 300
    expect(evaluateSafeFormula(tooManyTokens, {}).ok).toBe(false);

    const okDepth = "(".repeat(39) + "42" + ")".repeat(39);
    expect(evaluateSafeFormula(okDepth, {})).toEqual({ value: 42, ok: true });

    const tooDeep = "(".repeat(41) + "42" + ")".repeat(41);
    expect(evaluateSafeFormula(tooDeep, {}).ok).toBe(false);
  });
});

describe("parseAndNormalizeGenUiAppSpec", () => {
  it("repairs common LLM quirks and validates against GenUiAppSpecSchema", () => {
    const raw = {
      // missing version
      badge: "  Custom Yield Lab  ",
      inputs: [
        { key: "123 bad-key!", label: "Capital", min: 1000, max: 500, step: -10, defaultValue: 9999 }, // missing kind, min>=max, step<=0
        { key: "constructor", kind: "toggle", min: 0, max: 1, step: 1, defaultValue: 5 },
      ],
      computed: [{ key: "net", formula: "v_123_bad_key_ * 0.1" }],
      widgets: [
        {
          type: "kpi-grid",
          items: [
            { label: "Yield", formula: "net", format: "invalid_fmt" },
            { label: "Share", formula: "12.5", format: "percent" },
          ],
        },
        { type: "gauge", label: "Util", valueFormula: "50", min: 100, max: 50, format: "pct" },
        { type: "chart", title: "Curve", chartType: "unknown", xVar: "x", steps: 999, series: [{ key: "s1", formula: "x * 2" }] },
        { type: "unknown-widget", foo: 1 },
      ],
    };

    const spec = parseAndNormalizeGenUiAppSpec(raw);
    expect(spec).not.toBeNull();
    expect(GenUiAppSpecSchema.safeParse(spec).success).toBe(true);
    expect(spec!.version).toBe("1.0");
    expect(spec!.inputs[0].kind).toBe("slider");
    expect(spec!.inputs[0].key).toBe("v_123_bad_key_");
    expect(spec!.inputs[0].max).toBeGreaterThan(spec!.inputs[0].min);
    expect(spec!.inputs[0].step).toBeGreaterThan(0);
    expect(spec!.inputs[0].defaultValue).toBeLessThanOrEqual(spec!.inputs[0].max);
    expect(spec!.inputs[1].key).toBe("v_constructor");
    expect(spec!.inputs[1].defaultValue).toBe(1);
    expect(spec!.widgets).toHaveLength(3);
    if (spec!.widgets[0].type === "kpi-grid") {
      expect(spec!.widgets[0].items[0].format).toBe("number");
      expect(spec!.widgets[0].items[1].format).toBe("pct");
    }
    if (spec!.widgets[1].type === "gauge") {
      expect(spec!.widgets[1].max).toBeGreaterThan(spec!.widgets[1].min);
    }
    if (spec!.widgets[2].type === "chart") {
      expect(spec!.widgets[2].chartType).toBe("area");
      expect(spec!.widgets[2].steps).toBe(60);
    }
  });

  it("returns null for non-objects or specs without valid widgets", () => {
    expect(parseAndNormalizeGenUiAppSpec(null)).toBeNull();
    expect(parseAndNormalizeGenUiAppSpec({ widgets: [] })).toBeNull();
    expect(parseAndNormalizeGenUiAppSpec({ widgets: [{ type: "scenario-table", title: "Bad", rowValues: [1], columns: [] }] })).toBeNull();
  });
});

describe("buildGenUiMarketContext & formatGenUiValue", () => {
  it("builds full market context from SolanaPool + extras and falls back cleanly for null pool", () => {
    const ctx = buildGenUiMarketContext(SAMPLE_POOL, { sigmaAnnual: 0.88, high30d: 225, low30d: 140 });
    expect(ctx.spotPrice).toBe(180);
    expect(ctx.price).toBe(180);
    expect(ctx.tvl).toBe(22_000_000);
    expect(ctx.reserveUsd).toBe(22_000_000);
    expect(ctx.vol24h).toBe(48_000_000);
    expect(ctx.volume24hUsd).toBe(48_000_000);
    expect(ctx.feeBps).toBe(25);
    expect(ctx.feeRate).toBeCloseTo(0.0025);
    expect(ctx.baseApr).toBe(68.4);
    expect(ctx.change24h).toBe(4.5);
    expect(ctx.fdv).toBe(92_000_000_000);
    expect(ctx.marketCap).toBeUndefined();
    expect(buildGenUiMarketContext({ ...SAMPLE_POOL, marketCapUsd: 120_000_000_000 }).marketCap).toBe(120_000_000_000);
    expect(ctx.sigmaAnnual).toBe(0.88);
    expect(ctx.high30d).toBe(225);
    expect(ctx.low30d).toBe(140);
    expect(ctx.usdToVnd).toBe(25_400);

    const fallbackCtx = buildGenUiMarketContext(null);
    expect(fallbackCtx).toMatchObject({ spotPrice: 0, tvl: 0 });
    for (const key of ["vol24h", "baseApr", "feeBps", "change24h", "marketCap", "fdv"]) expect(fallbackCtx[key]).toBeUndefined();
    expect(fallbackCtx.usdToVnd).toBe(25_400);
  });

  it("formats all 8 value formats deterministically with en-US locale", () => {
    expect(formatGenUiValue(1250.5, "usd")).toBe("$1,250.50");
    expect(formatGenUiValue(1_500_000, "usd")).toBe("$1.50M");
    expect(formatGenUiValue(420, "usd_signed")).toBe("+$420");
    expect(formatGenUiValue(-420, "usd_signed")).toBe("-$420");
    expect(formatGenUiValue(12.34, "pct")).toBe("12.3%");
    expect(formatGenUiValue(12.34, "pct_signed")).toBe("+12.3%");
    expect(formatGenUiValue(-5.5, "pct_signed")).toBe("-5.5%");
    expect(formatGenUiValue(180.5, "price")).toBe("$180.50");
    expect(formatGenUiValue(0.0452, "price")).toBe("$0.0452");
    expect(formatGenUiValue(1234.567, "number")).toBe("1,234.57");
    expect(formatGenUiValue(30, "days")).toBe("30d");
    expect(formatGenUiValue(25_400_000, "vnd")).toBe("25.4M ₫");
    expect(formatGenUiValue(Number.NaN, "usd")).toBe("$0");
  });
});

describe("evaluateGenUiApp & built-in fallback specs", () => {
  it("re-evaluates computed vars inside scenario-table rows and chart sweeps", () => {
    const spec = parseAndNormalizeGenUiAppSpec({
      version: "1.0",
      badge: "Sweep Test",
      subtitle: "Verifies per-row and per-point computed re-evaluation",
      inputs: [{ key: "mult", label: "Multiplier", kind: "slider", min: 1, max: 10, step: 1, defaultValue: 2 }],
      computed: [
        { key: "baseVal", formula: "spotPrice * mult" },
        { key: "netVal", formula: "baseVal - 100" },
      ],
      widgets: [
        { type: "kpi-grid", items: [{ label: "Net", formula: "netVal", format: "usd_signed" }] },
        {
          type: "scenario-table",
          title: "Mult Matrix",
          rowVar: "mult",
          rowValues: [1, 3, 5],
          columns: [{ label: "Net", formula: "netVal", format: "usd_signed", highlightNegative: true }],
        },
        {
          type: "chart",
          title: "Net Curve",
          chartType: "line",
          xVar: "mult",
          xMinFormula: "1",
          xMaxFormula: "5",
          steps: 5,
          series: [{ key: "net", label: "Net", formula: "netVal" }],
        },
      ],
    })!;

    const res = evaluateGenUiApp(spec, { mult: 4 }, buildGenUiMarketContext(SAMPLE_POOL));
    expect(res.formulaErrors).toEqual([]);
    expect(res.computed.netVal).toBe(180 * 4 - 100);

    const table = res.widgets[1];
    expect(table.type).toBe("scenario-table");
    if (table.type === "scenario-table") {
      expect(table.rows.map((r) => r.cells[0].value)).toEqual([80, 440, 800]);
    }

    const chart = res.widgets[2];
    expect(chart.type).toBe("chart");
    if (chart.type === "chart") {
      expect(chart.points).toHaveLength(5);
      expect(chart.points[0].net).toBe(80);
      expect(chart.points[4].net).toBe(800);
    }
  });

  it("evaluates Leverage LP Cashflow and DCA Ladder fallback specs cleanly and triggers danger alerts", () => {
    const ctx = buildGenUiMarketContext(SAMPLE_POOL);

    const levSpec = buildLeverageLpCashflowFallbackSpec(SAMPLE_POOL);
    expect(GenUiAppSpecSchema.safeParse(levSpec).success).toBe(true);
    const levCalm = evaluateGenUiApp(levSpec, undefined, ctx);
    expect(levCalm.formulaErrors).toEqual([]);
    expect(levCalm.summaryKpis).toHaveLength(3);
    expect(levCalm.activeDangerCount).toBe(0);
    expect(levCalm.primaryPill?.tone).toBe("positive");

    const levCrash = evaluateGenUiApp(levSpec, { leverage: 5, priceMovePct: -55 }, ctx);
    expect(levCrash.formulaErrors).toEqual([]);
    expect(levCrash.activeDangerCount).toBeGreaterThanOrEqual(1);
    expect(levCrash.primaryPill?.tone).toBe("negative");

    const dcaSpec = buildDcaLadderFallbackSpec(null);
    expect(GenUiAppSpecSchema.safeParse(dcaSpec).success).toBe(true);
    const dcaOk = evaluateGenUiApp(dcaSpec, undefined, buildGenUiMarketContext(null));
    expect(dcaOk.formulaErrors).toEqual([]);
    expect(dcaOk.summaryKpis).toHaveLength(3);
    expect(dcaOk.activeDangerCount).toBe(0);

    const dcaLoss = evaluateGenUiApp(dcaSpec, { targetPricePct: -40, maxDropPct: 10 }, ctx);
    expect(dcaLoss.formulaErrors).toEqual([]);
    expect(dcaLoss.activeDangerCount).toBe(1);
    expect(dcaLoss.primaryPill?.label).toBe("Below Breakeven");
  });

  it("handles negative numbers, nested ternaries, and pct/safeDiv edge cases", () => {
    expect(evaluateSafeFormula("--7 + (-3 * -4) - (-5)", {})).toEqual({ value: 24, ok: true });
    expect(evaluateSafeFormula("-10 + -2.5 * 4", {})).toEqual({ value: -20, ok: true });
    expect(evaluateSafeFormula("shock < -30 ? -3 : shock < -10 ? -2 : shock < 0 ? -1 : 0", { shock: -25 })).toEqual({
      value: -2,
      ok: true,
    });
    expect(evaluateSafeFormula("a > 0 ? (b < 0 ? -10 : 10) : (b < 0 ? -20 : 20)", { a: -1, b: -5 })).toEqual({
      value: -20,
      ok: true,
    });
    expect(evaluateSafeFormula("pct(-50, 200)", {})).toEqual({ value: -25, ok: true });
    expect(evaluateSafeFormula("pct(0, 200)", {})).toEqual({ value: 0, ok: true });
    expect(evaluateSafeFormula("pct(50, 0)", {})).toEqual({ value: 0, ok: true });
    expect(evaluateSafeFormula("safeDiv(-15, 3)", {})).toEqual({ value: -5, ok: true });
    expect(evaluateSafeFormula("safeDiv(10, 0, 99)", {})).toEqual({ value: 99, ok: true });
    expect(evaluateSafeFormula("safeDiv(10, 0)", {})).toEqual({ value: 0, ok: true });
  });

  it("formats VND across small, million, billion, negative, and zero scales", () => {
    expect(formatGenUiValue(0, "vnd")).toBe("0 ₫");
    expect(formatGenUiValue(500_000, "vnd")).toBe("500,000 ₫");
    expect(formatGenUiValue(-750_000, "vnd")).toBe("-750,000 ₫");
    expect(formatGenUiValue(12_700_000, "vnd")).toBe("12.7M ₫");
    expect(formatGenUiValue(-12_700_000, "vnd")).toBe("-12.7M ₫");
    expect(formatGenUiValue(2_540_000_000, "vnd")).toBe("2.54B ₫");
    expect(formatGenUiValue(-1_250_000_000, "vnd")).toBe("-1.25B ₫");
    expect(formatGenUiValue(Number.NEGATIVE_INFINITY, "vnd")).toBe("0 ₫");
  });

  it("preserves English & Vietnamese labels and carries over compatible values across update_genui evolution", () => {
    const v1 = parseAndNormalizeGenUiAppSpec({
      version: "1.0",
      badge: "Vay SOL + LP 90 ngày",
      subtitle: "Tính lãi/lỗ ròng sau phí vay và sinh hoạt (English / Tiếng Việt)",
      inputs: [
        { key: "solQty", label: "Số lượng SOL", kind: "slider", min: 10, max: 500, step: 5, defaultValue: 80, unit: "SOL" },
        { key: "borrowUsd", label: "Vay USDC", kind: "slider", min: 500, max: 20_000, step: 500, defaultValue: 3_000, unit: "$" },
        { key: "legacyFlag", label: "Legacy Mode", kind: "toggle", min: 0, max: 1, step: 1, defaultValue: 1 },
      ],
      computed: [{ key: "netUsd", formula: "solQty * spotPrice - borrowUsd" }],
      widgets: [
        {
          type: "kpi-grid",
          title: "Tổng quan / Overview",
          items: [
            { label: "Tài sản ròng (USD)", formula: "netUsd", format: "usd_signed" },
            { label: "Quy đổi VND", formula: "netUsd * usdToVnd", format: "vnd" },
          ],
        },
      ],
    })!;

    // User tweaked sliders before triggering update_genui evolution
    const priorValues = { solQty: 120, borrowUsd: 18_000, legacyFlag: 1 };

    // Evolved spec narrows borrowUsd max to 15_000, drops legacyFlag, and adds slippagePct
    const v2 = parseAndNormalizeGenUiAppSpec({
      ...v1,
      inputs: [
        { key: "solQty", label: "Số lượng SOL", kind: "slider", min: 10, max: 500, step: 5, defaultValue: 80, unit: "SOL" },
        { key: "borrowUsd", label: "Vay USDC", kind: "slider", min: 500, max: 15_000, step: 500, defaultValue: 3_000, unit: "$" },
        { key: "slippagePct", label: "Phí trượt giá", kind: "slider", min: 0, max: 5, step: 0.1, defaultValue: 1.5, unit: "%" },
      ],
      computed: [
        { key: "grossUsd", formula: "solQty * spotPrice - borrowUsd" },
        { key: "netUsd", formula: "grossUsd * (1 - slippagePct / 100)" },
      ],
      widgets: [
        ...v1.widgets,
        {
          type: "scenario-table",
          title: "Bảng kịch bản giá SOL",
          rowVar: "spotPrice",
          rowValues: [100, 150, 200],
          rowLabel: "Giá SOL",
          rowLabelFormat: "price",
          columns: [
            { label: "Lãi/Lỗ USD", formula: "netUsd", format: "usd_signed", highlightNegative: true },
            { label: "Quy đổi VND", formula: "netUsd * usdToVnd", format: "vnd" },
          ],
        },
      ],
    })!;

    const evolved = evaluateGenUiApp(v2, priorValues, buildGenUiMarketContext(SAMPLE_POOL));
    expect(evolved.formulaErrors).toEqual([]);
    // Preserved compatible value, clamped tightened bound, defaulted new input, dropped obsolete key
    expect(evolved.values).toEqual({ solQty: 120, borrowUsd: 15_000, slippagePct: 1.5 });
    expect("legacyFlag" in evolved.values).toBe(false);

    const kpiWidget = evolved.widgets[0];
    expect(kpiWidget.type).toBe("kpi-grid");
    if (kpiWidget.type === "kpi-grid") {
      expect(kpiWidget.title).toBe("Tổng quan / Overview");
      expect(kpiWidget.items[0].label).toBe("Tài sản ròng (USD)");
      expect(kpiWidget.items[1].formatted).toContain("₫");
    }

    const tableWidget = evolved.widgets[1];
    expect(tableWidget.type).toBe("scenario-table");
    if (tableWidget.type === "scenario-table") {
      expect(tableWidget.title).toBe("Bảng kịch bản giá SOL");
      expect(tableWidget.rows[0].cells[0].isNegativeHighlight).toBe(true); // 120*100 - 15000 < 0
      expect(tableWidget.rows[2].cells[0].isNegativeHighlight).toBe(false); // 120*200 - 15000 > 0
    }
  });

  it("remains resilient with null/malformed pools, empty inputs, and missing scope variables", () => {
    const dirtyPool: SolanaPool = {
      ...SAMPLE_POOL,
      priceUsd: 0,
      reserveUsd: Number.NaN,
      volume24hUsd: Number.POSITIVE_INFINITY,
      feeTierBps: -10,
      estimatedBaseApr: Number.NaN,
      priceChange24h: Number.NaN,
      fdvUsd: null,
    };
    const safeCtx = buildGenUiMarketContext(dirtyPool, {
      sigmaAnnual: Number.NaN,
      high30d: Number.POSITIVE_INFINITY,
      low30d: Number.NaN,
    });
    expect(Object.values(safeCtx).every(Number.isFinite)).toBe(true);
    expect(safeCtx.spotPrice).toBe(0);
    expect(safeCtx.usdToVnd).toBe(25_400);

    const nullLev = evaluateGenUiApp(buildLeverageLpCashflowFallbackSpec(null), undefined, buildGenUiMarketContext(null));
    expect(nullLev.formulaErrors).toEqual([]);
    expect(nullLev.summaryKpis).toEqual([]);
    expect(nullLev.widgets[0]).toMatchObject({ type: "alert", severity: "warning" });
    for (const key of ["baseApr", "feeBps", "sigmaAnnual", "low30d", "high30d"]) expect(safeCtx[key]).toBeUndefined();
    const zeroFee = { ...SAMPLE_POOL, estimatedBaseApr: 0, feeTierBps: 0 };
    const free = evaluateGenUiApp(buildLeverageLpCashflowFallbackSpec(zeroFee), {}, buildGenUiMarketContext(zeroFee));
    expect(free.formulaErrors).toEqual([]);
    expect(free.computed.grossFeesUsd).toBe(0);

    const minimalSpec = parseAndNormalizeGenUiAppSpec({
      badge: "Empty Inputs App",
      subtitle: "Graceful error capture",
      inputs: [],
      widgets: [
        {
          type: "kpi-grid",
          items: [
            { label: "Constant", formula: "42", format: "number" },
            { label: "Missing Var", formula: "nonExistentVar + 1", format: "usd" },
          ],
        },
      ],
    })!;
    const minimalRes = evaluateGenUiApp(minimalSpec, undefined, {});
    expect(minimalRes.values).toEqual({});
    expect(minimalRes.summaryKpis[0].value).toBe(42);
    expect(minimalRes.summaryKpis[1].value).toBe(0);
    expect(minimalRes.formulaErrors.length).toBeGreaterThan(0);
  });
});
